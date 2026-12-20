# desktop · 门店收银台（Electron + Vue3）

设计依据：[`docs/design/2026-12-19-收银端desktop设计.md`](../../docs/design/2026-12-19-收银端desktop设计.md)。
定位：门店**前厅操作台**（开台、点单、收款、翻台、交班）+ **门店打印桥**（云端打印任务 → 本机热敏打印机）。
渲染进程用 Vue3（复用 `packages/ui` / `packages/shared`）；主进程负责云端会话续期、Socket.IO 连接、任务消费与硬件状态。

## 目录结构

```
apps/desktop-cashier/
├─ electron.vite.config.ts     双产物：main/preload → dist-electron/（CJS），renderer → dist/
├─ electron-builder.yml        打包单一配置源（NSIS/签名/自动更新源）
├─ shared/                     主进程 ↔ 渲染层契约（@ipc 别名）
│  ├─ ipc.ts                   白名单 channel + DesktopApi 类型 + BridgeConfig/BridgeStatus
│  ├─ print-options.ts         本机打印机选项（传输方式/纸宽/编码/绑定结构）
│  └─ print-contract.ts        打印链路 wire 契约（Socket 事件、下发/回执 schema、回执结果）
├─ electron/                   主进程（Node 环境，不跑 Vue）
│  ├─ main.ts                  窗口/托盘/生命周期/开机自启/安全基线/app:// 协议/窗口状态记忆/防息屏
│  ├─ preload.ts               contextBridge 暴露 window.posDesktop 具名方法（CJS）
│  ├─ services/
│  │  ├─ auth-session.ts       refresh token 唯一持有者：捕获、safeStorage 加密落盘、单飞刷新与轮换
│  │  ├─ config-store.ts       本机配置 + 打印历史 + 已处理任务缓存（JSON 落盘）
│  │  ├─ local-audit-store.ts  本机操作留痕（userData/local-audit.json，清缓存/重装不丢）
│  │  └─ updater.ts            electron-updater + generic provider
│  └─ print-bridge/            ★ 门店打印桥（常驻主进程）
│     ├─ index.ts              PrintBridge 编排：连接/注册/重连补发/状态探测/测试打印/历史
│     ├─ socket-client.ts      Socket.IO 动态令牌握手，socket:ready / register / dispatch / ack
│     ├─ task-consumer.ts      任务队列：本机幂等去重 → 模板渲染 → 驱动打印 → 回执
│     ├─ templates.ts          receipt-default / kitchen-default / refund-default / shift-default 渲染（列宽对齐）
│     ├─ document.ts           本机打印文档模型 + 测试页
│     ├─ processed-store.ts    已出纸/结果未知任务缓存（taskNo 去重，防重复出纸）
│     ├─ config.ts             配置归一化（clientId/绑定去重/枚举校验）
│     ├─ types.ts              PrintDriver 接口、错误分类与失败阶段（before-send / after-send）
│     └─ drivers/
│        ├─ profile.ts         机型 profile/编码（GB18030）/网口与 USB 地址解析
│        └─ retail-print-kit.driver.ts  retail-print-kit 实现（网口/USB/串口静默打印）
├─ src/                        渲染进程（Vue3 应用）
│  ├─ api/                     http.ts（Axios 信封/续期走主进程 IPC）、session.ts（内存 access token）
│  ├─ layouts/                 PosLayout（导航/门店/打印桥预警/空闲锁屏）、HomeRedirect
│  ├─ router/                  routes.ts（单一事实源）+ guard.ts（登录/改密/角色）
│  ├─ stores/                  pos.store.ts（当前门店）
│  ├─ shared/                  bridge.ts（window.posDesktop 封装）、utils（金额/时间）、feedback
│  └─ modules/
│     ├─ auth/                 登录、强制改密、403、锁屏
│     ├─ dashboard/            经营概况
│     ├─ session/              桌图总览、开台弹窗
│     ├─ order/                点单页（分类/搜索/规格口味/称重/落单/取消/换桌并台）
│     ├─ checkout/             收款页（逐单收款/找零预览/结账/清台）
│     ├─ shift/                交班页（渠道汇总/长短款/历史）
│     └─ settings/             本机打印机绑定、打印桥状态、测试打印、自启/更新、本机打印历史
└─ test/                       Vitest 单测（模板/回执语义/去重/驱动/配置/金额账单）
```

## 打印桥链路（对齐云端 print 模块）

```
员工登录 → 主进程捕获 refresh token（Set-Cookie / Cookie 罐）→ safeStorage 加密落盘
  → 打印桥单飞刷新 access token → Socket.IO 握手 auth.token = Bearer <token> → socket:ready
  → emit print:client:register { clientId, storeId, printerCodes } → ack { ok, dispatched }
      （云端把本店 PENDING 原子置 SENT 并逐条下发，重连补发只补 PENDING）
  → 收 print:task:dispatch { taskNo, printerCode, kind, templateId, data, ... }
      → 本机按 taskNo 幂等去重（已 PRINTED / UNKNOWN_AFTER_SEND 不再出纸，只补发回执）
      → 按 printerCode 匹配本机绑定 → 模板渲染成打印行 → RetailPrintKitDriver（GB18030 静默出纸）
      → 回执 print:task:ack { taskNo, result, reason? }
```

回执语义（与云端状态机一一对应，不可含糊）：

| 场景 | 回执 | 云端动作 | 本机动作 |
| --- | --- | --- | --- |
| 出纸成功 | `PRINTED` | SENT → PRINTED（终态） | 记入 processed 缓存 |
| 未绑定打印机 / 未知模板 / 连接失败 / 缺纸 / 开盖 | `FAILED_BEFORE_PRINT` | SENT → PENDING（retryCount+1，超上限转 FAILED） | 不写缓存；延迟 3s 重新注册拉回重试 |
| 字节已写出但无出纸确认（超时/断链） | `UNKNOWN_AFTER_SEND` | SENT → UNKNOWN（终态，禁止自动重试） | 记入 processed 缓存，绝不重打 |

- **会话依赖**：云端打印通道只认员工 JWT，所以打印桥靠当前登录会话续期（refresh token 主进程加密保管，锁屏/最小化/隐藏到托盘都不中断；**退出登录即停止**，下次登录自动恢复）。退出登录或会话失效时桥状态为「等待登录」。
- **单飞刷新 + 轮换落盘**：refresh token 每次刷新即轮换并触发重放检测，因此渲染层不再直连 `/auth/refresh`，统一经 IPC 由主进程刷新，避免并发刷新互相吊销。
- **本机绑定**：云端打印设备（`print_printers.code`）在管理后台维护；物理连接参数（网口 IP:端口 / USB vid:pid / 串口、纸宽、机型 profile、编码）属于门店本机事实，在设置页绑定，不进云端。
- **驱动隔离**：`PrintDriver { print(document), status() }`；底层 `retail-print-kit`（网口 TCP 9100 / USB 需可选依赖 `usb` / 串口需 `serialport`），可无痛替换。
- **中文编码**：统一覆盖 profile 为 `gb18030` 且清空代码页，测试页含中文与右对齐金额，装机用「测试打印」验收。
- **常驻**：开机自启（`--hidden`）+ 关闭窗口最小化到托盘；`backgroundThrottling:false` 保证隐藏时定时器不被节流；防息屏。

## 渲染层（收银台六个面）

| 路由 | 页面 | 角色（`POS_ACCESS`） | 要点 |
| --- | --- | --- | --- |
| `/dashboard` | 经营概况 | `dashboard`（门店管理层，STAFF 不可见） | 6 KPI + 热销 TOP5 + 近 7 日趋势，60s 轮询，口径复用 `/reports/sales` |
| `/tables` | 桌图总览 | 登录即可 | 按区域分组，占用态派生（空闲/用餐中/待清台），点空闲桌开台 |
| `/sessions/:id/order` | 点单 | 登录即可（`floor`） | 在售商品、规格/口味、称重、购物车落单挂会话、取消订单、换桌/并台 |
| `/sessions/:id/checkout` | 收款 | `cashier`（店长/经理） | 逐单收款（方式/实收/数字键盘/找零预览）、全清结账、清台 |
| `/shift` | 交班 | `cashier` | 时间段 + 备用金 + 实收现金 → 服务端算渠道汇总与长短款 → 交班单打印 |
| `/settings` | 设置 | 登录即可 | 打印机绑定（增删/编码/地址/纸宽/机型/编码）、桥状态与各机探测、测试打印、自启/更新、本机打印历史 |

- **会话安全**：access token 仅内存；refresh token 主进程加密落盘；共享设备 **16 小时** 强制重登（App.vue 每 30s 检查）；
  空闲 **10 分钟** 自动锁屏（`PosLayout`），锁屏时页面内容不渲染，工号+密码解锁并换新令牌。
- **路由模式**：hash（打包后经 `app://pos/index.html` 加载，history 刷新会 404）。
- **错误兜底**：`app.config.errorHandler` + `unhandledrejection` 统一提示；主进程记录 `uncaughtException`/`unhandledRejection`/渲染进程崩溃。

## Electron 工程细节（踩坑清单对应）

- **协议**：打包后（及本地跑 dist 冒烟）经自定义协议 `app://pos` 加载渲染层（`protocol.registerSchemesAsPrivileged` + `protocol.handle`），
  替代 `file://`：资源路径、CORS 来源（`app://pos`）与安全上下文都更可控；handler 内做路径穿越校验。
- **安全基线**：`contextIsolation`、`sandbox:true`、`nodeIntegration:false`、`webSecurity:true`；IPC 白名单 + **发送方来源校验**；
  生产 CSP（仅自身与 API 域名、禁 eval/内联脚本）；禁新窗口/禁导航/禁 webview/禁权限申请；生产禁用 DevTools。
- **preload 必须 CJS**：`sandbox:true` 下不能跑 ESM，electron-vite 单独输出 `preload.cjs` 且不清空 `dist-electron`。
- **主进程 CJS**：`electron-updater`/`electron-log` 等 CJS 依赖的具名导入在 ESM 下不兼容，主进程输出 `index.cjs`。
- **窗口状态记忆**：记住位置/尺寸/最大化，恢复时校验与现有显示器是否相交（防外接屏拔掉后窗口“消失”）。
- **单实例**：`requestSingleInstanceLock`，二次启动聚焦已有窗口；关闭窗口只隐藏到托盘。
- **崩溃恢复**：`render-process-gone`（非 clean-exit）自动 reload；`child-process-gone`/`unresponsive` 记录日志。
- **无外设/跨平台**：`safeStorage` 不可用时降级并告警；`usb` 为可选依赖并在打包时 `asarUnpack`。

## 开发与构建

```bash
# 本地开发（Electron 窗口 + Vite HMR，渲染层 /api 代理到 localhost:3000）
pnpm --filter @restaurant/desktop-cashier dev

# 类型检查 / lint / 单测 / 构建
pnpm --filter @restaurant/desktop-cashier typecheck
pnpm --filter @restaurant/desktop-cashier lint
pnpm --filter @restaurant/desktop-cashier test
pnpm --filter @restaurant/desktop-cashier build

# 打包（Windows NSIS，/S 静默安装；需在 Windows 或带 wine 的 CI 上执行签名）
UPDATE_FEED_URL=https://updates.example.com/pos pnpm --filter @restaurant/desktop-cashier package:win
```

环境变量：

| 变量 | 用途 |
| --- | --- |
| `VITE_API_BASE_URL` | 渲染层请求的云端地址（不带 `/api/v1`），同时决定生产 CSP 的 `connect-src` 白名单与默认云端服务地址；开发期留空走 Vite 代理 |
| `UPDATE_FEED_URL` | `electron-updater` generic 更新源（OSS/COS + CDN，`latest.yml` 与安装包） |

## 与云端对接的约定

- **打印协议**：见 `shared/print-contract.ts`（`socket:ready` / `print:client:register` / `print:task:dispatch` / `print:task:ack`）。
  事件名、载荷字段与后端 `socket.gateway.ts`、`print.service.ts` 保持一致；待云端 shared 稳定后可改为直接引用 `@restaurant/shared`。
- **模板**：`templateId` 支持 `receipt-default` / `kitchen-default` / `refund-default` / `shift-default`；未知模板回执 `FAILED_BEFORE_PRINT`（重试耗尽后交人工）。
  云端已接入业务事件钩子：**交班成功**建交班单；**结账单（RECEIPT）恒在收款成功**同事务建单。**后厨单（KITCHEN）按门店级「出单时机」开关**（`stores.kitchen_print_timing`，迁移 0024）：默认 `ON_ORDER` 落单即出后厨单（正餐先吃后付，加菜即出加菜单；收款时只出结账单，按 `bizNo` 查重不双打）；`ON_PAY` 落单不出纸、收款成功时同出后厨单 + 结账单（快餐/茶饮先付后吃）。店长/经理可在收银台「设置 → 门店出单设置」切换，超管可在管理端「组织与门店」切换。
  退款单模板已备但售后登记暂不自动出单（业务口径待定）。模板数据字段容忍多种命名（`orderNo/bizNo`、`totalAmount/amount`、`items/goods` 等），缺字段降级省略。
- **打包环境 CORS**：渲染层来源为 `app://pos`，后端 `CORS_ORIGINS` 需包含 `app://pos`（并允许 credentials）；登录/刷新 Cookie 由主进程
  通过响应头捕获与手工 `Cookie` 头携带，不依赖浏览器跨站 Cookie 策略。
- **后端接口（已落地，多端共用）**：桌台档案 `GET /store/stores/:storeId/tables`、桌台会话 `/table-sessions`（开台/换桌/并台/结账/清台/列表详情）、
  交班 `/cash-shifts`（创建/列表/详情）均已由后端提供，桌面端直接消费；桌台档案的增改在管理端「资源管理 → 桌台管理」，
  交班记录在管理端「资金管理 → 交班记录」只读核对（财务/管理端共用同一份数据与口径）。

## 测试

`pnpm --filter @restaurant/desktop-cashier test` 覆盖 49 项纯逻辑单测：

- `test/task-consumer.test.ts`：出纸成功回执、未绑定/未知模板/连接失败回执发出前失败、写出后无确认回执结果未知且禁止重打、重复下发不二次出纸、队列去重与串行、回执失败不阻塞、缓存淘汰与持久化。
- `test/templates.test.ts`：列宽（CJK 双宽）与左右对齐、结账/后厨/退款/交班模板渲染、缺字段降级、未知模板报错。
- `test/print-driver.test.ts`：网口/USB 地址解析、profile 回退与 GB18030 编码（真实编码器输出可解码中文）、指令映射（样式复位/开钱箱/切纸/二维码）、缺纸/开盖/离线状态映射、错误分类与失败阶段、未配置地址报错。
- `test/bridge.test.ts`：配置归一化（clientId/去重/枚举校验）、未绑定不建连、未登录等待登录、测试打印与状态探测、清空历史。
- `test/money.test.ts`：找零按分比较、长短款公式与文案、会话账单聚合、购物车行金额/称重/转下单入参。
