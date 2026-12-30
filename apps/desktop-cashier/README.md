# desktop-cashier · 门店收银台（Electron + Vue3）

定位：门店前厅操作台（开台、点单、称重录入、收款、交班、清台）+ 常驻**打印桥**（云端打印任务 → 本机热敏打印机）+ 店长/厨师长工作台独立窗口 + 后厨第二屏只读 KDS。详细设计见 [`docs/系统设计文档/11-门店前台终端设计.md`](../../docs/系统设计文档/11-门店前台终端设计.md)。

## 目录结构

```
apps/desktop-cashier/
├─ electron.vite.config.ts     双产物：main/preload → dist-electron/（CJS），renderer → dist/
├─ electron-builder.yml        打包配置源（NSIS/签名/自动更新源）
├─ shared/                     主进程 ↔ 渲染层契约（IPC、打印协议、本机打印机选项）
├─ electron/                   主进程（Node 环境）
│  ├─ main.ts                  窗口/托盘/生命周期/自启/安全基线/app:// 协议/窗口状态/防息屏
│  ├─ preload.ts               contextBridge 暴露 window.posDesktop 具名方法（CJS）
│  ├─ services/                auth-session（refresh token 加密保管与单飞刷新）、config-store、local-audit-store、updater
│  └─ print-bridge/            Socket 注册/重连补发/任务消费/模板渲染/驱动打印/回执/本机去重
├─ src/                        渲染进程（Vue3）
│  ├─ api/                     http.ts（Axios 信封、续期走主进程 IPC）、session.ts（内存 access token）
│  ├─ layouts/                 PosLayout（导航/门店/打印桥预警/空闲锁屏）、HomeRedirect
│  ├─ router/                  routes.ts + guard.ts
│  ├─ stores/                  pos.store.ts（当前门店）
│  ├─ shared/                  bridge.ts、金额/时间工具、反馈
│  └─ modules/                 auth / dashboard / session / order / checkout / shift / settings / print / settlement / stock / store / kds
└─ test/                       Vitest 纯逻辑单测
```

## 页面与能力

| 路由/窗口 | 页面 | 角色（POS_ACCESS）与要点 |
| --- | --- | --- |
| `/dashboard` | 经营概况 | 门店管理层可见；KPI、热销 TOP5、近 7 日趋势，60s 轮询 |
| `/tables` | 桌图总览 | 按区域分组，占用态派生，点空闲桌开台 |
| `/takeout`、`/orders` | 外带与订单 | 外带单/历史订单查询与收款入口 |
| `/sessions/:id/order` | 点单 | 规格/口味、称重菜录入、购物车落单、加菜、取消、退菜复核、换桌并台 |
| `/sessions/:id/checkout` | 收款 | 逐单/整桌收款、找零预览、渠道流水号、称重未录入拦截、退款/免单复核、清台 |
| `/shift` | 交班 | 时间段 + 备用金 + 实收现金 → 渠道汇总与长短款 → 交班单打印 |
| `/settings` | 设置 | 门店出单时机、后厨大屏配置（自动轮换/秒数/顺序/等待时长/恢复默认）、本机打印机绑定、打印桥状态、测试打印、自启/更新、打印历史 |
| `/manager-workbench` | 店长/厨师长工作台 | 独立窗口；按权限显示本店菜品、日结、打印、库存与采购页签 |
| `/kds` | 后厨第二屏 | 共享只读看板，复用当前登录会话打开 |

- 称重菜：`WeightEntryDialog` 录入金额（重量选填）并回写订单应收；未全部录入时收款被服务端拦截。
- 退菜与资金风控：未收款已上菜行禁止退菜；已出厨单整单取消/退菜需不同经理工号 + 资金 PIN 复核；退款/免单复核。
- 会话安全：access token 仅内存；refresh token 主进程 `safeStorage` 加密落盘；共享设备 16 小时强制重登、10 分钟空闲锁屏（锁屏不渲染页面内容）。

## 打印桥链路

```
员工登录 → 主进程捕获 refresh token（加密落盘、单飞刷新轮换）
  → Socket.IO 握手 → socket:ready → print:client:register { clientId, storeId, printerCodes }
     云端把本店 PENDING 原子置 SENT 并逐条下发；重连只补 PENDING
  → 收 print:task:dispatch → 本机按 taskNo 幂等去重 → 匹配 printerCode 绑定
  → 模板渲染（结账/后厨/退款/交班）→ PrintDriver（retail-print-kit，网口/USB/串口，GB18030）
  → print:task:ack { taskNo, result, reason? }
```

| 场景 | 回执 | 云端 | 本机 |
| --- | --- | --- | --- |
| 出纸成功 | `PRINTED` | SENT → PRINTED（终态） | 记入 processed 缓存 |
| 未绑定/未知模板/连接失败/缺纸/开盖 | `FAILED_BEFORE_PRINT` | SENT → PENDING（retryCount+1，超限转 FAILED） | 不写缓存，延迟重新注册拉取 |
| 字节已写出但无出纸确认 | `UNKNOWN_AFTER_SEND` | SENT → UNKNOWN（终态，禁止自动重试） | 记入 processed 缓存，绝不重打 |

- 云端维护打印设备编码、模板、分厨路由与开关；物理连接参数（网口 IP:端口 / USB vid:pid / 串口、纸宽、机型 profile、编码）属于本机配置，在设置页绑定。
- `PrintDriver { print(document), status() }` 隔离底层 `retail-print-kit`；主进程 `backgroundThrottling: false`，隐藏到托盘/锁屏不中断打印；退出登录停止桥。
- 模板：`receipt-default` / `kitchen-default` / `refund-default` / `shift-default`；未知模板回执 `FAILED_BEFORE_PRINT`。
- 出单时机 `ON_ORDER` 落单即出后厨单，`ON_PAY` 收款成功同出后厨单 + 结账单；结账单始终在收款成功时生成并按 `bizNo` 查重。

## Electron 与安全约定

- 打包后经 `app://pos` 自定义协议加载（hash 路由），后端 `CORS_ORIGINS` 必须包含 `app://pos`。
- 安全基线：`contextIsolation`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、IPC 白名单 + 发送方来源校验、生产 CSP（禁 eval/内联脚本）、禁新窗口/导航/webview/权限申请、生产禁用 DevTools。
- preload 与主进程输出 CJS；单实例锁；窗口状态记忆并校验显示器；托盘常驻与自启；渲染进程崩溃恢复；`electron-updater` generic 更新源。
- 环境变量：`VITE_API_BASE_URL`（云端地址，不带 `/api/v1`；开发留空走 Vite 代理）、`UPDATE_FEED_URL`（自动更新源，可选）。

## 开发与构建

```bash
pnpm --filter @restaurant/desktop-cashier dev        # Electron 窗口 + Vite :5174
pnpm --filter @restaurant/desktop-cashier typecheck
pnpm --filter @restaurant/desktop-cashier lint
pnpm --filter @restaurant/desktop-cashier test       # 任务消费/模板/驱动/配置/金额等纯逻辑单测
pnpm --filter @restaurant/desktop-cashier build
pnpm --filter @restaurant/desktop-cashier package:win  # Windows NSIS 安装包（需 Windows 或 wine CI）
```

真实 Electron 窗口需要图形环境；仓库不包含已签名安装包，门店装机验收步骤见 [`docs/ops/部署与备份恢复手册.md`](../../docs/ops/部署与备份恢复手册.md)。
