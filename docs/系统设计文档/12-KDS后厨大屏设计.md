# KDS 后厨大屏设计（KDS）

> 定位：**顾客订单与后厨之间的桥梁**——以展示为核心，把"顾客点了什么、做成什么样"讲清楚。接单/出餐等状态流转由门店前台终端完成，KDS 界面只读。状态：已落地。
> 端总览见《餐饮管理系统架构设计》8.1、8.4；业务口径见《业务场景与领域设计》6.2、6.3；详细设计见 `docs/design/2026-12-19-KDS后厨设计.md`。

## 1. 基本信息

| 项 | 内容 |
| --- | --- |
| 定位 | 后厨展示面（订单 → 后厨的桥梁），**只读** |
| 端（应用） | KDS：**一套能力、多个部署点** |
| 使用者 | 后厨；管理端查看者（店长/超管临时查看） |
| 技术栈 | Vue3 + `@restaurant/kds` 共享包；`web-management` 独立路由 `/kds`、`desktop-cashier` 第二屏窗口 `#/kds` |
| 状态 | 已落地 |
| 总览表对应行 | 后厨 · KDS |

## 2. 定位与职责

**KDS 的第一性是"展示/理解"，不是"操作台"**：它把顾客订单清晰呈现在后厨眼前，让后厨知道"顾客点了什么、要做成什么样"，是顾客（订单）与后厨的桥梁。状态流转虽在订单域存在，但**操作权在门店前台终端**，KDS 各部署点都不显示接单/出餐按钮。

- **订单展示（核心）**：按门店拉已收款/制作中的工单，卡片展示单号、桌号/取餐号、等待时长、订单行快照（菜名、规格、口味、数量/重量、行备注）。读的是下单瞬间的快照，总部改名/门店改价/删规格都不影响已下单工单的显示。
- **实时到达**：收款成功推 `kds:ticket:new` 到本店 Room；首次拉取保证开屏有数据，断线时降级 30 秒兜底轮询。
- **多屏同步**：订单状态变更推 `kds:ticket:changed`，同店所有 KDS 看板同步刷新。
- **不做流转入口**：接单（`PAID → PREPARING`）、出餐（`PREPARING → COMPLETED`）由 `desktop-cashier` 前台终端操作；KDS 只消费状态、展示结果。

## 3. 边界：明确不做什么

| 不做 | 归属 / 原因 |
| --- | --- |
| 不点餐、不收银 | 顾客端三壳 / `desktop-cashier` |
| 不接单、不出餐、不叫号/催菜/等叫/退菜 | 操作权在 `desktop-cashier` 前台终端；一期订单头两档流转，复杂流转未实现 |
| 不做后台配置 | `web-management`（KDS 工程上寄居管理端，但不写管理配置） |
| 不做重复建表 | KDS 是订单数据的消费视图，不引入新领域表 |
| 不 JOIN 实时主数据 | 只读订单行快照，改名改价不影响历史工单（设计稿 D3） |
| 不允许 KDS 跨店切换（第二屏） | 第二屏锁定设备门店；跨店查看走 web-management 的数据范围 |

> 一句话：**KDS 该做的是"把订单讲清楚"，不是"把流程管起来"**。不要往它身上加操作职责。

## 4. 一套能力，多个部署点

共享展示逻辑只维护一份（`packages/kds`）；各部署点只注入身份来源和门店来源的差异。

| 部署点 | 入口 | 身份来源 | 门店来源 | 操作按钮 |
| --- | --- | --- | --- | --- |
| `web-management` | `/kds?storeId=<uuid>` | 管理端登录态（HTTP 拦截器注入 session token） | URL 参数 / 下拉选择，数据范围内跨店（超管任意门店、门店员工本店） | 不显示（只读） |
| `desktop-cashier` 第二屏 | 设置页「打开后厨大屏」/ 托盘菜单 | 主进程设备身份（门店员工短期 access token，经 `auth:bootstrap` 注入） | 锁定设备所属门店，不可切换 | 不显示（只读） |
| 移动 APP 内嵌 WebView | 门店页「后厨」列（本店 KDS 待上工单看板） | 内嵌只读会话（一次票免登录 + 预热保活） | 锁定本店，竖屏适配 | 不显示（只读） |

**共同点**：`KdsBoard.vue` 展示、等待时长/状态色调等纯函数、`createKdsApi()` 查询、`connectKdsRealtime()` 事件翻译，全部来自 `@restaurant/kds`；`showActions` 默认 false，两端均不传。

**差异点**：`HttpAdapter` / `RealtimeAdapter` 由各端壳层注入（管理端复用自身 axios/socket 封装；第二屏用独立 axios 实例 + Socket.IO，凭证取自主进程）。

### 4.1 web-management 查看入口

- 路由 `/kds`，支持链接直达 `/kds?storeId=<uuid>`，便于把当前门店看板链接分享给同事。
- 门店下拉仅列数据范围内门店；带 `storeId` 但不在范围时由接口 403 兜底并提示。
- 定位：店长临时看进度、或没有第二屏时在浏览器兜底查看，**不提供接单/出餐**。

### 4.2 desktop-cashier 第二屏（日常生产形态）

- 主进程 `electron/kds-window.ts` 提供选屏纯函数：优先外接显示器（`internal=false`），无外接屏退回主屏全屏；`electron/main.ts` 创建全屏独立窗口加载 `#/kds`，已有窗口则聚焦复用。
- IPC：`window:open-kds` 打开/聚焦；`auth:bootstrap` 只把**短期 access token + 门店身份**交给渲染层，不暴露 refresh token（refresh token 始终由主进程持有）。
- 后厨免登录：token 过期由渲染层重新 bootstrap；请求 401 时自动重新取凭证并重试一次。
- 渲染层 `/kds` 为独立路由（`requiresAuth: false`），不进收银台布局、不参与 16 小时会话时钟；身份、门店均由设备引导注入。
- 入口：设置页「后厨第二屏」卡片 + 托盘菜单「打开后厨大屏」。

### 4.3 移动 APP 内嵌 WebView（2026-12-24 落地）

- 门店页「后厨」列以 WebView 嵌入 KDS 只读看板（`web-management` 的 `/kds` 内嵌页），走一次票免登录 + 只读锁店会话；Android 侧预热 WebView 保活，兼容旧版 WebView 的 `oklch` 颜色回退。
- 只加入专属只读房间 `kds-store:{storeId}`，**不加入门店员工 Room**（避免收到群语音、打印提示等员工事件）；竖屏适配下菜品列表可滚动、桌台可横滑、暂停自动轮换。
- 见 `docs/design/2026-12-25-App内嵌KDS免登录与竖屏适配设计.md`。

## 5. 与其他端的职责关系

| 对端 | 关系 | 数据 / 事件流向 |
| --- | --- | --- |
| 顾客端三壳 | **桥梁的两端**：顾客下单 → KDS 展示；顾客看进度 ← 订单状态（二期） | 经 `api` + Socket.IO 门店 Room；不直连 |
| `desktop-cashier` | **并列互补**：前台接单/出餐并打纸质厨单，KDS 第二屏电子看板同步展示状态 | 两端都从 `api` 取事实，端间不直连 |
| `web-management` | 工程上寄居（同源、同构建产物、独立路由），**定位独立** | 管理端配打印时机/门店 → KDS 展示；KDS 不写管理配置 |
| 移动 APP | 后厨人员（厨师长等）用 APP；KDS 是大屏展示 | 订单/工单经 `api`；APP 做移动作业，KDS 做集中展示 |

## 6. 权限与数据范围

- 功能权限码 `PERMISSIONS.KDS_ACCESS`（`kds:access`）授予**所有登录角色**（含财务）：KDS 信息可公开，但未登录/已禁用工号仍拦在门外。
- route 层用 `requirePermission(KDS_ACCESS)` 集中声明功能准入；service 层 `listTickets` 用 `resolveStoreScope()` / `assertStoreInScope()` 兜底数据范围——门店员工看本店，超管/财务看全部（财务白名单则看白名单）。两处职责不重叠。
- Socket.IO 握手复用 HTTP JWT；单店账号进连即加入本店 Room，跨店账号用 `join-store` 二次校验后订阅，KDS 只消费本店事件；App 内嵌只读看板仅进 `kds-store:{storeId}` 房间。

## 7. 共享与依赖（一朵云原则）

- **`apps/api` 是唯一事实源**：工单列表走 `GET /api/v1/kds/tickets`，状态流转复用 `PATCH /api/v1/orders/:id/status`；不建 KDS 表。
- `packages/shared`：订单状态机、Socket 事件名与 payload 类型（`KdsTicketEventPayload`）集中在 `constants/socket.ts`，前后端单一事实源。
- `packages/kds`：各部署点共用的展示组件、API/实时适配器接口、事件翻译与等待时长纯函数；壳层只注入差异。
- Socket.IO：按门店 Room 隔离（`store:{storeId}` / App 内嵌只读 `kds-store:{storeId}`），另有 `kds:config:changed` 推送门店展示配置变更；断线 30 秒兜底轮询。

## 8. 落地状态与相关文档

- 共享包：`packages/kds/`（`src/components/KdsBoard.vue`、`src/api.ts`、`src/realtime.ts`、`src/domain.ts`、`src/adapters.ts`）。
- 管理端：`apps/web-management/src/modules/kds/`（`KdsView.vue`、`api/kds.adapter.ts`）、路由 `/kds`（旧 `kds.api.ts` 已删除）。
- 桌面端：`apps/desktop-cashier/electron/kds-window.ts`、`electron/main.ts`（第二屏窗口 + IPC）、`src/modules/kds/`（设备适配 + 视图）、路由 `#/kds`、设置页与托盘入口。
- 后端：`apps/api/src/modules/kds/`（`GET /kds/tickets`、`GET/PATCH /kds/config`），实时事件在 `order.service.ts` 收款/状态变更时推送，`kds:config:changed` 在配置变更时广播。
- 移动 APP：门店页「后厨」列内嵌 WebView 只读看板（见 §4.3）。
- 详细设计：`docs/design/2026-12-19-KDS后厨设计.md`（D1 不做订单项五态、D2 Socket.IO、D3 消费快照、D4 数据范围）、`docs/design/2026-12-24-KDS轮换与出餐闭环设计.md`、`docs/design/2026-12-25-App内嵌KDS免登录与竖屏适配设计.md`。
- 二期候选：订单项五态与顾客端进度回推、档口分单、超时 30 分钟高亮——均属《业务场景与领域设计》6.3 的目标态，一期未实现。
