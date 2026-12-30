# 顾客点单 Web 端设计（`web-consumer`）

## 1. 定位与职责

`apps/web-consumer` 是顾客扫码点单与门店咨询的浏览器端壳层，与微信小程序同属顾客端定位：负责扫码/进店、桌会话点单、共享购物车、订单与进度、桌台聊天、联系门店咨询、门店风格预览与代客点单 WebView 入口。业务规则与 API 定义来自 `packages/consumer-core` / `packages/shared`，H5 不重复实现领域逻辑。

## 2. 技术栈

Vue 3 + Vite + Vue Router（history）+ Pinia + TanStack Query + Tailwind v4 + shadcn-vue 基础组件；实时通道使用 Socket.IO 客户端。

## 3. 路由与页面

| 路由 | 页面 | 说明 |
| --- | --- | --- |
| `/` | 首页/扫码点单 | 扫码入口、门店列表与当前会话入口 |
| `/scan` | 扫码 | 解析桌码参数、开台/加入会话 |
| `/store/:storeId` | 门店预览 | 展示门店公开信息与扫码引导 |
| `/preview/:storeId` | 风格预览 | 管理端配置的顾客端风格/模板预览 |
| `/entry` | 代客点单入口 | App WebView 用一次性 ticket 换顾客凭证后进入本桌菜单 |
| `/contact` | 联系门店 | 按门店选择并进入售前咨询 |
| `/store-chat/:storeId` | 门店咨询对话 | 未扫码场景的文本/图片咨询（仅门店开启咨询时可用） |
| `/s/:sessionId/menu` | 点餐 | 分类/菜品/规格口味弹层/称重菜/搜索 |
| `/s/:sessionId/cart` | 购物车 | 共享购物车、全桌确认单、提交下单 |
| `/s/:sessionId/orders` | 本桌订单 | 订单状态、进度、退菜/售后后的最新展示 |
| `/s/:sessionId/chat` | 联系服务员 | 桌台聊天：文本、图片、快捷语、引用回复、弱网草稿/重试 |
| `/s/:sessionId/info` | 门店信息 | 门店公开资料、服务电话等 |

路由守卫：进入 `/s/:sessionId/*` 前检查本地游客会话是否有效，缺失/过期重定向 `/scan?expired=1`。

## 4. 数据与状态

- 顾客游客态按 `sessionId` 存浏览器存储；会员态使用独立会员令牌（与游客/员工令牌隔离）。
- 查询通过 `consumer-core` 的 `createConsumerApi` 与统一 query key；菜单、购物车、会话、订单、聊天、门店咨询各自封装 query/mutation。
- 菜单统一调用后端 `/api/v1/consumer/menu`，不在端上拼菜单；菜品展示含固定价与称重菜单位（如 `/斤`）；称重菜可加入购物车并下单，金额在员工录入前显示「待称重」。
- 下单提交时服务端在事务内重新校验售罄/下架/规格/价格并重算金额；端上不信任本地价格与应付金额。
- 桌台聊天与门店咨询通过 `guest-chat-session` / `store-inquiry` / `guest-chat` 领域模块管理；消息支持乐观发送、失败重试、弱网草稿与自动补发；聊天记录保留口径由服务端控制（桌聊 48 小时兜底 + 04:00 清理已结束会话；咨询 30 天滑动 TTL）。

## 5. 实时同步

通过 `consumer-core` 的 Socket 编解码与事件映射订阅：

- `consumer:cart:updated`（同桌共享购物车）；
- `consumer:session:updated`（开台/结账/清台/reopen/售后等会话状态）；
- `consumer:order:updated`（订单/制作/完成/取消/划菜退款）；
- `consumer:menu:changed`（改价/沽清/上下架 → 失效菜单与购物车）；
- `consumer:store:updated`（门店公开配置/主题/公告/名称等）；
- `consumer:chat:message` / `consumer:chat:closed` / `consumer:chat:reset`（桌台聊天）；
- 门店咨询线程对应事件（新消息/重置）。

断线重连后全量失效相关查询并重拉；非实时场景按共享的 `CONSUMER_QUERY_TIMING` 兜底轮询（菜单 60s、会话/购物车 15s，聊天与咨询 30s 兜底）。

## 6. 交互与视觉

- 「纸本食单」视觉：暖纸底、深色主调、哑光黄铜点睛、宋体标题 + 黑体正文；支持手机与平板横屏/竖屏布局。
- 价格与结算金额采用视觉降权（避免喧宾夺主）；操作按钮（加购、备注、规格等）保持统一字号与触控热区。
- 呼叫服务员/联系服务员统一收敛为桌会话「联系服务员」聊天入口，不另设复杂服务请求状态机；订单与加购入口位于菜单/购物车/本桌订单页。
- 提交订单前展示全桌确认单；同桌多人操作有轻提示与「我加的/同桌加的」归属标记。

## 7. 环境与构建

| 变量 | 说明 |
| --- | --- |
| `VITE_API_BASE_URL` / 默认代理 | 开发期 `/api`、`/socket.io` 代理到 `127.0.0.1:3000`；生产按部署域名配置 |
| `CONSUMER_APP_BASE_URL`（后端） | 生成桌码 `scanUrl` 的 H5 根地址，必须与部署地址一致 |

命令：`pnpm --filter @restaurant/web-consumer dev`（5175）、`build`、`typecheck`、`test`、`lint`。

## 8. 当前边界

- 在线支付未接入：支付适配器当前不可用，不展示假支付按钮；下单后按门店模式由员工收款或提示到前台付款。
- 不做会员折扣、积分、优惠券、储值；会员仅承载身份与历史订单。
- 电子发票未实现；外带/自取以 H5 桌会话模式或员工端代客外带为主，顾客自助外带入口未开放。
