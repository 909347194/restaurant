# desktop · 门店收银台（Electron + Vue3）

设计依据：[`docs/design/2026-12-19-收银端desktop设计.md`](../../docs/design/2026-12-19-收银端desktop设计.md)。
定位：门店**前厅操作台**（开台、点单、收款、翻台、交班）+ **门店打印桥**（云端打印任务 → 本机热敏打印机）。
渲染进程用 Vue3（复用 `packages/ui` / `packages/shared`）；主进程负责云端 Socket.IO 连接、任务消费与硬件状态。

## 目录结构

```
apps/desktop/
├─ electron.vite.config.ts     双产物：main/preload → dist-electron/，renderer → dist/
├─ electron-builder.yml        打包单一配置源（NSIS/签名/自动更新源）
├─ shared/ipc.ts               主进程 ↔ 渲染层 IPC 契约（白名单 channel + 类型 + 默认配置）
├─ electron/                   主进程（Node 环境，不跑 Vue）
│  ├─ main.ts                  窗口/托盘/生命周期/开机自启/安全基线（CSP、sandbox、白名单 IPC）
│  ├─ preload.ts               contextBridge 暴露 window.posDesktop 具名方法
│  ├─ services/
│  │  ├─ config-store.ts       本机配置 JSON + safeStorage 加密设备凭证（DPAPI/Keychain）
│  │  └─ updater.ts            electron-updater + generic provider（OSS/COS 更新源）
│  └─ print-bridge/            ★ 门店打印桥（常驻服务，不依赖渲染层登录）
│     ├─ index.ts              PrintBridge 编排：重连/心跳/状态广播/测试打印
│     ├─ socket-client.ts      Socket.IO 设备凭证握手，收 print:job，回 print:ack
│     ├─ api.ts                REST：heartbeat / pending 补拉 / ack（设备凭证头认证）
│     ├─ job-consumer.ts       任务队列：幂等去重、串行打印、指数退避重试、ACK 回执
│     ├─ idempotency.ts        已打印幂等键本地缓存（ACK 失败重连不重复出纸）
│     ├─ device-status.ts      在线/缺纸/开盖 → 设备状态口径
│     ├─ types.ts              PrintDriver 自研接口与错误分类（驱动隔离）
│     └─ drivers/
│        ├─ profile.ts         机型 profile/编码（GB18030）/网口与 USB 地址解析
│        └─ retail-print-kit.driver.ts  retail-print-kit 实现（网口/USB/串口静默打印）
├─ src/                        渲染进程（Vue3 应用）
│  ├─ api/                     http.ts（Axios 统一信封/续期）、session.ts（内存 access token）
│  ├─ layouts/                 PosLayout（导航/门店/打印桥预警/空闲锁屏）、HomeRedirect
│  ├─ router/                  routes.ts（单一事实源）+ guard.ts（登录/改密/角色）
│  ├─ stores/                  pos.store.ts（当前门店）
│  ├─ shared/                  bridge.ts（window.posDesktop 封装）、utils（金额/时间）、feedback
│  └─ modules/
│     ├─ auth/                 登录、强制改密、403、锁屏
│     ├─ dashboard/            经营概况（D10）
│     ├─ session/              桌图总览、开台弹窗
│     ├─ order/                点单页（分类/搜索/规格口味/称重/落单/取消/换桌并台）
│     ├─ checkout/             收款页（逐单收款/找零预览/结账/清台）
│     ├─ shift/                交班页（渠道汇总/长短款/历史）
│     └─ settings/             打印桥配置、状态、测试打印、自启、更新、打印历史/补打
└─ test/                       Vitest 单测（打印消费重试/幂等、账单/找零/长短款、驱动指令）
```

## 打印桥链路（D8）

```
云端下单/收款/交班 → 服务端生成 print_jobs（幂等键唯一）
  → Socket.IO 推 print:job  ┐
  → 断线重连 GET /print/jobs/pending 补拉 ┘→ PrintJobConsumer
      → 幂等缓存去重（已打印的 idemKey 只回执不重复出纸）
      → RetailPrintKitDriver（ESC/POS 直发，GB18030 中文，静默出纸）
      → ACK PRINTED / FAILED（HTTP 权威 + Socket 加速）
      → 失败分类：缺纸/掉线/开盖/超时 → 指数退避重试（1s→2s→…封顶 30s，最多 5 次）→ DEAD 告警
  同时：每 30s 探测打印机状态 → heartbeat 上报 ONLINE/NO_PAPER/ERROR/OFFLINE → 前台顶部预警
```

- **设备凭证**：与员工 JWT 分离，设备注册时一次性下发；主进程用 `safeStorage` 加密落盘（Windows DPAPI），
  渲染层只写不读（`hasSecret` 标记）。HTTP 头：`x-device-id` + `x-device-secret`（`PRINT_DEVICE_AUTH_HEADERS`）。
- **Socket 握手**：`auth: { type: 'print-bridge', deviceId, secret }`，服务端入 `store:{storeId}` 房间。
- **打印载荷**（`packages/shared/src/schemas/print.ts`）：`{ paperWidth, lines: [text|divider|feed|qr], cut?, openDrawer?, encoding? }`，
  服务端渲染好行与样式，客户端只做指令翻译，保证口径唯一。
- **驱动隔离**：`PrintDriver { print(payload), status() }`；底层 `retail-print-kit`（网口 TCP 9100 / USB 需可选依赖 `usb` / 串口需 `serialport`），
  可无痛替换 `node-thermal-printer` / `escpos`。
- **中文编码**：统一覆盖 profile 为 `gb18030` 且清空代码页，测试页含中文与右对齐金额，装机用「测试打印」验收。
- **常驻**：开机自启（`--hidden`）+ 关闭窗口最小化到托盘，员工未登录也持续打印。

## 渲染层（收银台六个面）

| 路由 | 页面 | 角色（`POS_ACCESS`） | 要点 |
| --- | --- | --- | --- |
| `/dashboard` | 经营概况 | `dashboard`（门店管理层，STAFF 不可见） | 6 KPI + 热销 TOP5 + 近 7 日趋势，60s 轮询，口径复用 `/reports/sales` |
| `/tables` | 桌图总览 | 登录即可 | 按区域分组，占用态派生（空闲/用餐中/待清台），点空闲桌开台 |
| `/sessions/:id/order` | 点单 | 登录即可（`floor`） | 在售商品、规格/口味、称重、购物车落单挂会话、取消订单、换桌/并台 |
| `/sessions/:id/checkout` | 收款 | `cashier`（店长/经理） | 逐单收款（方式/实收/数字键盘/找零预览）、全清结账、清台 |
| `/shift` | 交班 | `cashier` | 时间段 + 备用金 + 实收现金 → 服务端算渠道汇总与长短款 → 交班单打印 |
| `/settings` | 设置 | 登录即可 | 打印桥配置/状态/测试打印、开机自启、更新、打印历史与补打 |

- **会话安全**：access token 仅内存；refresh 走 HttpOnly Cookie；共享设备 **8 小时** 强制重登（App.vue 每 30s 检查）；
  空闲 **10 分钟** 自动锁屏（`PosLayout`），锁屏时页面内容不渲染，工号+密码解锁并换新令牌。
- **路由模式**：hash（打包后 `file://` 加载，history 会 404）。

## 开发与构建

```bash
# 本地开发（Electron 窗口 + Vite HMR，渲染层 /api 代理到 localhost:3000）
pnpm --filter @restaurant/desktop dev

# 类型检查 / lint / 单测 / 构建
pnpm --filter @restaurant/desktop typecheck
pnpm --filter @restaurant/desktop lint
pnpm --filter @restaurant/desktop test
pnpm --filter @restaurant/desktop build

# 打包（Windows NSIS，/S 静默安装；需在 Windows 或带 wine 的 CI 上执行签名）
UPDATE_FEED_URL=https://updates.example.com/pos pnpm --filter @restaurant/desktop package:win
```

环境变量：

| 变量 | 用途 |
| --- | --- |
| `VITE_API_BASE_URL` | 渲染层请求的云端地址（不带 `/api/v1`），同时决定生产 CSP 的 `connect-src` 白名单；开发期留空走 Vite 代理 |
| `UPDATE_FEED_URL` | `electron-updater` generic 更新源（OSS/COS + CDN，`latest.yml` 与安装包） |

## 与后端的对接补充约定

以下为 desktop 落地时对设计文档 §4 的必要补充（需后端 S1–S3 同步提供）：

- `GET /table-sessions/:id`：会话详情（含 `orders` 行快照），点单/收款页使用；列表接口不带 `orders` 控制体积。
- `GET /store/stores/:storeId/tables`：桌台档案列表（前置依赖：桌台档案配置）。
- 打印设备认证头：`x-device-id` / `x-device-secret`；Socket 握手 `auth: { type: 'print-bridge', deviceId, secret }`。
- `POST /orders` 支持 `tableSessionId`；`Order` 返回 `tableSessionId`（已在 `packages/shared` 契约中声明）。
- 打包环境从 `file://` 加载渲染层，refresh Cookie 跨站携带需后端对桌面来源配置 `SameSite=None; Secure` + CORS 白名单（开发期同源代理不受影响）。

## 测试

`pnpm --filter @restaurant/desktop test` 覆盖 30 项纯逻辑单测：

- `test/print-consumer.test.ts`：打印成功回执、同幂等键只出一单、可恢复错误指数退避后恢复、非可恢复立即失败、重试上限转 DEAD、非法载荷拒绝。
- `test/print-driver.test.ts`：网口/USB 地址解析、profile 回退与 GB18030 编码（真实编码器输出可解码中文）、指令映射（样式复位/开钱箱/切纸/二维码）、缺纸/开盖/离线状态归并、错误分类。
- `test/money.test.ts`：找零按分比较、长短款公式与文案、会话账单聚合、购物车行金额/称重/转下单入参。
