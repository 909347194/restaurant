# 顾客点单 Web 端设计（`web-consumer`）

> 定位：**顾客扫码点餐入口的浏览器壳**，与微信小程序"同一定位、不同端"。状态：规划。
> 端总览见《餐饮管理系统架构设计》8.1；业务流程见《业务场景与领域设计》3、4、6 节。

## 1. 基本信息

| 项 | 内容 |
| --- | --- |
| 定位 | 顾客端（顾客点单 Web） |
| 端（应用） | `web-consumer` |
| 使用者 | 顾客 |
| 技术栈 | Vue3 + Vite + TypeScript |
| 状态 | 规划 |
| 总览表对应行 | 顾客端 · `web-consumer`（顾客点单 Web） |

## 2. 定位与职责

面向到店顾客，**扫码进入桌会话后自助完成点单闭环**：

- **看菜单**：按分类浏览菜品、SKU 规格、选项（做法/辣度/加料），展示门店实时可售状态（沽清/售罄不可下单）。
- **同桌共享购物车**：多人扫码进同一桌会话，购物车按桌聚合，任一人加购全员可见（业务见《业务场景与领域设计》6.4）。
- **下单**：堂食按轮次下单（加菜单独立成轮），外带直接下单；下单即触发厨单打印与 KDS 推送。
- **叫号 / 排队**：取餐号、叫号屏联动。
- **看订单进度**：按桌会话聚合展示"本桌 N 道：X 已上桌 · Y 制作中 · Z 已下单"，通过 Socket.IO 实时回推（进度口径见《业务场景与领域设计》6.3，二期实现）。

## 3. 边界：明确不做什么

| 不做 | 归属 |
| --- | --- |
| 员工功能、收银结算、开台清台 | 员工模式移动 APP / `desktop-cashier` |
| 菜单、价格、库存、权限等后台配置 | `web-management` |
| 后厨订单展示（只读；接单/出餐在前台终端） | KDS |
| 重复实现点餐业务规则 | 复用 `packages/shared`，见第 5 节 |

> 顾客端只承载"顾客能做的事"；同一桌的结账可由前台 `desktop-cashier`、员工模式 APP 或顾客线上自付完成，但**顾客端本身不是收银台**。

## 4. 与其他端的职责关系

| 对端 | 关系 | 数据 / 事件流向 |
| --- | --- | --- |
| 微信小程序 | **同一定位、不同端**：跑同一套点餐逻辑，仅 UI 与平台适配分离 | 共享 `packages/shared` 业务层、Zod schema、`packages/api-client`；无端间直连 |
| 移动 APP 点单模式 | 同一定位的第三个端 | 同上；顾客可任选端下单，订单统一进 `api` |
| `web-management` | 两套独立 Web 应用，定位不同、不互相替代 | 管理端配置菜单/价格/库存 → 顾客端消费；共用工程栈与共享包 |
| `desktop-cashier` | 前台作业端 vs 顾客自助端 | 顾客端下单 → 厨单由前台终端打印；堂食结账可在前台完成 |
| KDS | **订单与后厨的桥梁的两端** | 顾客下单 → KDS 展示工单；顾客的进度视图 ← 订单状态回推（二期） |

## 5. 共享与依赖（一朵云原则）

- **`apps/api` 是唯一事实源**：顾客端所有菜单、桌会话、购物车、订单读写只走 `api`，不与其他端直连。
- `packages/shared`：点餐业务层、Zod schema、口径常量（菜品状态、订单状态、权限码等）前后端单一事实源。
- `packages/api-client`：类型化接口与统一响应/错误出口，不重复封装请求层。
- Socket.IO：按桌会话 Room 推送订单进度；连接复用统一鉴权与按门店 Room 隔离。

## 6. 落地状态与相关文档

- 代码：`apps/web-consumer`（规划，尚未创建）。
- 设计稿：`docs/design/2026-12-20-顾客扫码点单web-consumer设计.md`。
- 依赖的前置能力：桌会话与购物车接口、订单项状态机与进度推送（二期）、线上支付（如启用）。
- **当前实现（2026-12-21）**：`apps/web-consumer` 已落地，采用「纸本食单」视觉（暖纸底、单一深色主调、哑光黄铜点睛、宋体标题 + 黑体正文、字徽占位），范围先聚焦正餐堂食；详见 `docs/design/2026-12-21-顾客端纸本食单视觉升级与范围约定.md`。

## 7. 桌台聊天与服务入口（顾客端 H5 + 小程序）

> 设计依据：`docs/design/2026-12-22-顾客扫码聊天与门店接待设计.md`、`docs/design/2026-12-22-顾客聊天Consumer端实施计划.md`。H5 与小程序共用 `@restaurant/consumer-core` 的同一套状态机，只换壳层。

### 7.1 分层

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 契约 | `packages/shared`（`constants/guest-chat.ts`、`schemas/guest-chat.ts`、`constants/socket.ts`） | 路径常量、字数/大小上限、mime 白名单、消息/状态/分页/发送入参 Zod、`consumer:chat:message` / `consumer:chat:closed` 事件与 payload |
| 核心 | `packages/consumer-core`（`guest-chat.ts`、`guest-chat-session.ts`） | 纯函数（乐观气泡、合并去重、未读计数、预览摘要、lastSeenAt 前进）+ 框架无关控制器 `createGuestChatController`（start / refreshState / loadOlder / sendText / sendImage / retry / markSeen / socket 入口 / 媒体缓存）|
| 图片适配 | H5 `apps/web-consumer/src/modules/chat/media.ts`；小程序 `apps/miniapp-consumer/src/platform/media.ts` | H5：canvas 压缩 → multipart 上传；带令牌读 blob → objectURL → revoke。小程序：`chooseMedia` → 必要时 `compressImage` → `Taro.uploadFile`（解析字符串信封）；`Taro.downloadFile` 取 `tempFilePath` |
| 壳层 | H5 `stores/guest-chat.ts` + `modules/session/SessionServiceButton.vue` + `modules/chat/*`；小程序 `shared/stores/guest-chat.ts` + `modules/session/components/service-button.tsx` + `modules/chat/*` | 响应式桥接快照、聊天页 UI、未读角标 |

### 7.2 入口与落位（终稿）

- 顾客端只有一个「服务」入口（图标 + 未读数字角标）：H5 菜单页头 `[门店][桌号][人数][订单][服务•]`，子页（购物车/订单/门店信息）子页头复用 `SessionServiceButton`；小程序菜单顶部操作组 `[订单][服务•][刷新]`，购物车信息行右侧、订单页 hero 右上角挂 `ServiceButton`；订单页底部不再重复放「呼叫服务员」。
- 点击「服务」入口**直接进入本桌会话页**（不再弹二选一面板，也不再提供「叫服务员到桌 / 给门店留言」按钮）：它的本质就是**向服务员求助、咨询或提需求**（加餐具、催菜、结账、菜品问题等），消息和回复都留在同一段会话里。未开启在线咨询时，H5 跳到本桌「门店信息」页、小程序跳到门店信息页（`inSession=1`），页面内可打电话联系门店。
- **打电话联系门店集中在「门店信息」页**：H5 `InfoView` / `StorePreviewView` 的 `tel:` 行标注「打电话联系门店」+ 号码 + 「拨打」胶囊；小程序 `modules/store/index`（由创建门店时配置的 `store.phone` 驱动）按钮为「打电话联系门店」，`inSession=1` 时底部改为「返回菜单」并隐藏扫码点单，会话内可从菜单页点门店名进入。聊天/咨询页统一叫「联系服务员」，不再叫「联系门店」。
- 会话页定位：页头为门店 · 桌号（无额外快捷呼叫按钮）；空态说明「加餐具、催菜、结账或其它问题，都可以直接问；服务员看到会回复」并附快捷语；输入框占位「输入消息，服务员看到会回复」。
- 原 `POST /consumer/call-staff` 服务铃接口与后端落库 / Socket 推送保留在服务端（收银台仍在监听），顾客端 UI 不再暴露该动作（H5 与小程序已移除 `use-service-call` 与冷却逻辑）。门店电话来自门店创建时配置的 `stores.phone`，顾客端只读展示与 `tel:` / `makePhoneCall` 拨打。
- 聊天页：H5 `/s/:sessionId/chat`（name `chat`）；小程序 `modules/chat/index`（`navigateTo`，会话取当前游客凭据 `currentSessionId`，不接受外部传 sessionId）。只有聊天页推进 `lastSeenAt`（`markSeen`），打开面板/中间页不清未读。
- 代客点单（`staffMode`）与已结束会话（`CLOSED` / `ABANDONED`，或状态 `canSend=false`）隐藏服务入口；聊天页只读展示已加载消息并隐藏输入区。

### 7.3 状态与数据流

- 控制器状态：`idle → loading → ready | error`；`enabled=false`（后端未开启 / 404 / 403 降级）只展示「本店暂未开启在线咨询，如需帮助请直接联系身边的服务员」；`closed=true` 冷切关闭态（输入区收起、SENDING→FAILED）。
- 发送：先插入乐观气泡（`id=pending:{clientMsgId}`，图片带 localPreview）→ 图片先上传拿 `mediaId` → `POST /consumer/chat/messages`（`clientMsgId` 幂等）→ 服务端消息按 `clientMsgId` 替换乐观项；失败 `FAILED` 可点击重试，重试复用同一 `clientMsgId`、已拿到的 `mediaId` 不重传。
- 分页：首屏/重连拉最新一页（默认 30，上限 50），向上 `before=最早一条 createdAt` 加载更早；`40909` 表示会话已结束，转关闭态而不是报错。
- 实时：顾客端 socket 白名单补 `consumer:chat:message` / `consumer:chat:closed`；这两条事件不进 `mapRealtimeEvent`（不进 query 失效），由控制器的 `onSocketMessage/onSocketClosed` 合并到气泡列表（按 `id` 去重、`(createdAt,id)` 排序、忽略其他 `sessionId`、关闭后不再追加）。重连/回前台只对 `session/menu/cart` 白名单失效 + `controller.refreshState()`，不再全量失效（避免已关闭会话重拉 409）。
- 图片读取一律带游客令牌：H5 走 blob URL（媒体缓存上限 60，淘汰/卸载时 `revokeObjectURL`）；小程序走 `tempFilePath`（平台托管）。消息 DTO 的 `media` 只含 `id/mime/width/height`，没有公开 URL。

### 7.4 当前落地状态（2026-12-22）

- 已实现并通过检查：`packages/shared`（单测 6 例）、`packages/consumer-core`（单测 30 例，包内 66 例全绿）、`apps/web-consumer`（`vue-tsc` / `eslint` / `vite build` 通过）、`apps/miniapp-consumer`（`tsc` / `eslint` / `build:weapp` 通过）。
- 后端 `apps/api` 的 `guest-chat` 模块尚在并行线实现（迁移止于 `0053`），A 段未与真实接口联调；上线前需在微信侧补齐 `chooseMedia` 隐私保护指引声明与 `uploadFile/downloadFile` 合法域名。

