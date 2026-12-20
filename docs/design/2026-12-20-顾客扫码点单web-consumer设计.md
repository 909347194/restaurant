# 顾客扫码点单 Web（web-consumer）设计

| 项目 | 内容 |
| --- | --- |
| 文档版本 | v1.0（设计稿，待评审） |
| 创建日期 | 2026-12-20 |
| 文档状态 | 设计稿：只定方案与边界，不含实现；评审后再拆实施任务 |
| 文档定位 | 面向消费者的扫码点单 H5（`web-consumer`）产品、交互、前端架构、后端接口与多门店方案；同时定义它与未来点单小程序「同一产品、两个壳」的共享方式 |
| 前置阅读 | `docs/系统设计文档/02-业务场景与领域设计.md`（§3/§4/§5/§6）、`docs/系统设计文档/01-餐饮管理系统架构设计.md`、`docs/系统设计文档/05-客户端工程规范.md`、`docs/design/2026-12-19-收银端desktop设计.md`（D11）、`docs/系统设计文档/03-组织与权限设计.md`（§9） |
| 现状基线 | `master` 提交 `1121fa3`（门店级出单时机、行级退菜/售后退款、结账后加菜已落地） |

> 一句话结论：`web-consumer` 不是把 `web-management` 或 `desktop` 改小，而是**第三条独立前端产品线**——公开互联网、手机浏览器、匿名顾客身份；它复用既有桌会话/订单/打印/KDS 领域能力，新增独立的 `/api/v1/consumer/*` 入口、游客凭证、服务端共享购物车与（二期）在线支付；业务逻辑沉到框架无关的 `packages/consumer-core`，供 H5 壳与未来小程序壳共用。

---

## 目录

1. [背景与目标](#1-背景与目标)
2. [现状分析：web-management 与 desktop 的关系](#2-现状分析web-management-与-desktop-的关系)
3. [产品定位：一套顾客端，两个壳](#3-产品定位一套顾客端两个壳)
4. [多门店设计](#4-多门店设计)
5. [业务流程与状态](#5-业务流程与状态)
6. [信息架构与页面交互（H5）](#6-信息架构与页面交互h5)
7. [前端工程架构](#7-前端工程架构)
8. [后端接口与数据设计](#8-后端接口与数据设计)
9. [在线支付设计（二期）](#9-在线支付设计二期)
10. [与既有端的协同与改动清单](#10-与既有端的协同与改动清单)
11. [安全、风控与合规](#11-安全风控与合规)
12. [分期交付与验收](#12-分期交付与验收)
13. [设计决策与待评审问题](#13-设计决策与待评审问题)
14. [参考资料](#14-参考资料)

---

## 1. 背景与目标

### 1.1 背景

- 业务定位是**单品牌连锁自持门店、无骑手配送**，顾客点餐以**扫码**为主：先下单记账、餐后结账，也支持线上直接买单（`docs/系统设计文档/02-业务场景与领域设计.md` §1）。
- 既有系统只有两个员工端：
  - `web-management`：总部/财务/店长用的管理后台 + KDS 大屏；
  - `desktop`：门店 Electron 收银台 + 打印桥。
- 桌会话、签名桌码（D11）、扫码开台（`source=QR`、`opened_by` 可空、`opened_by_name="顾客自助"`）、订单挂会话、门店出单时机（`ON_ORDER`/`ON_PAY`）、行级退菜、售后退款、结账后重新开台均已落地；**顾客侧入口尚未实现**。
- 产品要求：
  1. `web-consumer` 与未来点单小程序是**同一个东西的两个壳**（同业务、同接口、同规则，只是运行容器不同）；
  2. **多门店**：同一品牌下多家门店共用系统，顾客扫码必须落到正确门店，数据与购物车绝不跨店；
  3. 仅设计、形成文档，不改代码。

### 1.2 目标（P0 + P1 总目标）

| 维度 | 目标 |
| --- | --- |
| 顾客体验 | 扫码即用，无需下载、无需注册登录；看菜单 → 同桌多人共享购物车 → 下单 → 看进度/加菜 → 到收银台或线上买单 |
| 门店协同 | 顾客订单与员工点单走**同一条**会话/订单/打印/KDS/结账链路；后厨单、结账小票、交班与报表口径不分裂 |
| 多门店 | 桌码绑定「门店 + 桌台」；门店级开关（是否开放扫码点单、是否允许顾客自助开台、是否支持线上支付、公告、暂停接单） |
| 工程 | H5 壳 + 未来小程序壳共享契约与领域核心；不复制定价、规格、校验、状态规则 |
| 安全 | 公开端独立命名空间与限流；游客凭证最小权限、仅限本桌会话；所有金额服务端计算；支付以渠道回调 + 主动查单为准 |

### 1.3 范围边界

| 范围内（P0 / P1） | 范围外（本期不做，后续阶段再议） |
| --- | --- |
| 堂食扫码点单（桌码）、同桌多人共享购物车、多轮加菜、顾客自助开台（点选人数） | 外卖配送、到店自提、骑手；打包带走 |
| 顾客端查看本桌订单/金额/已退信息、呼叫服务员/催菜/退菜申请（P1） | 会员、积分、优惠券、储值（一期占位）、电子发票 |
| 线上支付（微信内 JSAPI / 微信外 H5 / 支付宝 WAP）及退款、对账（P1） | AA 分账、按菜分单、部分请客（二期） |
| 门店级顾客点单开关与暂停接单、公告；管理端配置与二维码 | 附近门店定位、门店列表/导航（P2 可选）、多品牌 SaaS 多租户 |
| 与 desktop / KDS / 打印 / 报表的既有链路打通 | 评价、分享裂变、营销活动、AI 推荐（独立规划） |
| 未来小程序壳的共享边界与适配层设计 | 本期不实现小程序代码 |

---

## 2. 现状分析：web-management 与 desktop 的关系

### 2.1 两端对照

| 维度 | `web-management` | `desktop` |
| --- | --- | --- |
| 定位 | 管理后台 + 财务/总部配置 + **KDS 大屏** | 门店**固定位收银台** + 前厅操作 + 门店打印桥 |
| 使用者 | 超管、财务、店长、总部职能；后厨（KDS 角色） | 店长、经理、收银员、前厅员工 |
| 运行形态 | 浏览器 SPA（Vue3 + Vite，history 路由） | Electron（Vue3 + Vite，hash 路由）；主进程常驻打印桥 |
| 鉴权 | 员工工号 + 密码；`Bearer access token`（内存）+ HttpOnly refresh Cookie | 员工工号 + 密码；主进程持 refresh token 单飞续期并加密落盘 |
| 权限模型 | `PAGE_ACCESS` / `PAGE_VISIBILITY` 页面可见性 + 接口权限码；超管/财务可跨店只读 | `POS_ACCESS` 收银台角色矩阵（`floor` / `cashier` / `dashboard`），锁本店 |
| 模块（`src/modules/`） | auth / dashboard / store / employee / permission / order / kds / print / report / finance / settlement / stock / cash-shift / operation-log | auth / dashboard / session / order / checkout / shift / settings / store |
| 核心写入 | 组织门店、菜单与商品、桌台档案与**桌码签发**、员工权限、日结、库存、售后只读等 | 开台/换并台/清台、点单、收款、结账、退菜/售后退款、交班、打印设备设置、沽清 |
| 实时能力 | Socket.IO：KDS 接单（`kds:*`）；管理页 15–30s 轮询 | Socket.IO：打印桥（握手/任务下发/回执）；点单/会话 15–30s 轮询 |
| 共享层 | `@restaurant/shared`（Zod 契约/常量）+ `@restaurant/ui`（shadcn-vue）+ Pinia + TanStack Query + Axios | 同左（+ Electron 专属 `retail-print-kit`） |

### 2.2 关系本质

1. **同一个后端、同一个库、同一套领域模型**：两端都调 `/api/v1/*`，读写同一批 `stores / store_goods / dining_tables / table_sessions / orders / order_items / order_adjustments / print_tasks` 等表；桌会话与订单是两端协作的交汇点（web-management 管档案与监督，desktop 管现场作业）。
2. **共享契约与组件，不共享页面/状态**：两端各自独立构建、独立路由、独立登录态；通过 `@restaurant/shared` 保证 Zod 校验与 DTO 一致，通过 `@restaurant/ui` 保持桌面端视觉一致；数据实时一致性靠「服务端为唯一事实源 + 轮询/ Socket 失效」。
3. **职责互补而非替代**：
   - web-management「不做实时点餐作业」：配置菜单/桌台、签发桌码、KDS 出品、看报表、财务核对；
   - desktop「不做总部配置」：门店内开台、点单、收款、打印、交班；
   - 两端都**不是顾客端**：全部接口在员工鉴权 + `store.scope` 数据范围内，CORS 只放行内部来源，页面为横屏桌面密度，没有游客身份、公开菜单、共享购物车、在线支付入口。
4. **对 web-consumer 的直接启示**：
   - 不能复用员工接口给浏览器里的匿名顾客（会泄露员工姓名、内部字段，并暴露越权面）；
   - 但**必须复用领域规则**（价格计算、规格/选项校验、沽清校验、出单时机、库存扣减、KDS/打印触发），不能另写一套「顾客专用下单逻辑」；
   - 现有的共享工程方式（`shared` 契约 + 按业务域分模块 + Pinia/TanStack Query + Socket 事件常量）可以延续，但 UI 与 API 层要面向移动端/公开网络重新设计。

### 2.3 现有可复用资产与缺口

| 已有资产（可直接复用/抽取） | 现状位置 | 对 web-consumer 的用途 |
| --- | --- | --- |
| 签名桌码（`storeId + tableId + HMAC-SHA256`）与解析函数 | `table-qr.service.ts`、`shared/constants/table-session.ts`（`buildTableQrScanPath` / `parseTableQrScanPath`） | 扫码入口；**注意当前 `scanPath` 是相对路径 `/scan?...`**，需补公开域名前缀 |
| 扫码开台（有 OPEN 会话直接进入、无则 `source=QR` 开台、SETTLED 409、并发唯一键兜底、30 分钟无单 `ABANDONED`） | `table-qr.service.ts`、`table-session.service.ts` | 抽取为内部 `resolveOrOpenSessionByQrTx`，顾客公开接口与员工扫码共用 |
| 桌会话状态机 `OPEN → SETTLED → CLOSED`（+ `ABANDONED`）、换台/并台/结账/清台/reopen | `session` 模块 | 直接沿用；顾客端只读状态并响应实时事件 |
| 订单核心：门店在售/沽清校验、规格 SKU、选项组、称重、服务端定价、抹零规则、订单号、出单时机 | `order/order.service.ts`、`order.print.ts`、`print.service.ts` | 抽取下单事务核心，顾客下单与员工下单共用；新增订单来源 |
| 行级退菜（`voided_quantity/amount`）、售后净额、退款打印任务 | `order` 模块、`order-adjustment` | 顾客端展示有效量额与已退标签；退款由员工发起 |
| 实时通道（Socket.IO 按门店 Room、员工 JWT 握手） | `infra/socket/socket.gateway.ts`、`shared/constants/socket.ts` | 新增游客握手与 `session:{id}` / `consumer-store:{storeId}` Room |
| 前端工程基线 | `shared`（Zod/常量）、`ui`、`web-management`/`desktop` 的 TanStack Query 约定 | Pinia + TanStack Query + Axios + Tailwind；新增 `packages/consumer-core` |

| 当前缺口（本设计需新增/改造） | 说明 |
| --- | --- |
| 订单「来源」与匿名创建人 | `orders.created_by` 目前 `NOT NULL` 且外键 `employees`；顾客下单无员工。需允许空并新增 `source`/`guest_id`/`client_request_id` |
| 游客身份与公开接口 | 无 `identityType=GUEST` 的令牌、无公开命名空间、无限流策略 |
| 桌码绝对地址 | `issueTableQr().scanPath` 为相对路径，需 `CONSUMER_APP_BASE_URL` 生成完整 URL 给二维码 |
| 门店级顾客点单配置 | 无「开启扫码点单 / 暂停接单 / 允许自助开台 / 在线支付开关 / 公告」 |
| 同桌共享购物车 | 完全没有；需服务端购物车 + 幂等命令 + 实时广播 + 提交事务 |
| 在线支付 | 仅有员工收银 `payOrder`（现金/微信/支付宝等仅记账，无渠道对接）；无支付单、回调、查单、退款、对账 |
| KDS 口径与订单项进度 | KDS 默认只取 `PAID/PREPARING`，`ON_ORDER` 未收款单不进 KDS；无订单项级履约状态 |
| desktop 对新顾客单的即时感知 | 目前靠轮询；需新增「顾客新单」门店事件与提示 |
| 服务请求 | 无呼叫服务员 / 催菜 / 退菜申请通道 |

---

## 3. 产品定位：一套顾客端，两个壳

### 3.1 产品定义

「顾客点单端」是一个产品，包含两层：

- **产品核心（唯一）**：同一套页面信息架构、同一套业务规则、同一套接口契约、同一套实时事件；核心代码放 `packages/consumer-core`（框架无关 TS）+ `packages/shared`（Zod DTO/常量）。
- **壳（按运行容器适配）**：
  - `apps/web-consumer`：浏览器 H5（扫码即开，主力交付，也是一切功能的「黄金实现」）；
  - `apps/miniapp`（未来）：微信小程序（Taro React，按架构文档既定选型），复用 `consumer-core` 与 `shared`，替换传输/存储/支付/UI 适配。

> 与《业务场景与领域设计》§3「顾客点单 Web 与小程序是同一套逻辑的两个壳」、§6.4「同桌多人共享购物车」、§6.3「订单项状态与进度」保持一致；本文把「一套逻辑」落成可执行的包边界与契约。

### 3.2 两个壳的能力边界

| 能力 | web-consumer（H5） | 小程序（未来） | 共享层 |
| --- | --- | --- | --- |
| 扫码进入（桌码 → 门店/桌台/会话） | URL `/scan?...`，含微信内置浏览器 | 微信「扫普通链接二维码打开小程序」映射同一桌码 URL，或小程序码 | `consumer-core` 的 resolve 流程 + `shared` 解析 |
| 菜单/规格/选项/购物车/下单/会话详情 | ✓ | ✓ | 全部 API service 与规则在 `consumer-core` |
| 实时同步 | `socket.io-client` 或原生 WebSocket | 适配器（Taro WebSocket / socket.io-weapp 选型验证） | 事件名与 payload 在 `shared`，连接接口在 `consumer-core` |
| 支付 | 微信内：JSAPI（需公众号 openid）；微信外：H5 支付 / 支付宝 WAP | 小程序支付（`wx.requestPayment`） | 支付意图接口统一，壳只负责调起与回跳 |
| 身份 | 匿名游客令牌（本地存储） | 匿名游客令牌 + 可选微信 openid | 同一 `guestToken` 模型 |
| 登录/会员 | P0 不要求；P2 可选手机号/微信 | P1/P2 微信授权 | 后续统一顾客身份模块 |
| UI | Vue3 + Tailwind 移动 H5 组件 | Taro React 组件 | 设计 token 与文案可共享，UI 代码不强行共享 |
| 分享 | 复制链接/浏览器分享 | 小程序转发卡片 | 文案由 `consumer-core` 生成 |
| 运行约束 | 微信 X5 / iOS Safari / Android Chrome；弱网刷新 | 微信审核、包体、域名白名单 | — |

### 3.3 为什么 H5 壳用 Vue3 而不是「一套 Taro 同时出 H5 + 小程序」

| 方案 | 说明 | 评估 |
| --- | --- | --- |
| A. 现在就用 Taro(React) 一套代码同时出小程序 + H5 | 单一代码库、最大复用 | Taro 3 在 H5 端用运行时模拟 DOM / WebComponent，社区实测渲染开销明显高于原生 DOM（携程多端实践测试大量重复渲染耗时约为原生 `div` 的 7 倍）；H5 点餐首屏/滚动/弱网体验是顾客第一印象；且现有团队 Web 资产全部是 Vue3 + Tailwind + shadcn-vue，引入 React/Taro 同时维护 `web-management` 与 `desktop` 的技术栈差异变大。**不作为 H5 主方案** |
| B. H5 用 Vue3，未来小程序用 Taro(React)，业务逻辑共享到 `consumer-core` | 两套 UI 壳，但**零重复**的接口/状态/校验/流程核心；符合既定架构选型（小程序 Taro React、Web Vue3）与客户端工程规范；H5 可直接复用团队 Vue 工程经验 | **推荐**。代价是两端 UI 各写一遍 + 壳级验收需要「能力清单 + 契约测试」兜底；AI 编码下重复 UI 成本可控 |
| C. 引入 uni-app(Vue3) 一套出 H5 + 小程序 | 市场开源点餐项目常见（yshop-drink / 三勾 / 暹罗均用 uni-app） | 与《系统架构设计》§2.1 明确否决 uni-app 的既定决策冲突；不因 C 端项目推翻全仓技术选型 |

**结论**：`web-consumer` 采用 **Vue3 + Vite + TypeScript + Tailwind CSS + Pinia + TanStack Query + Axios + Socket.IO Client**，移动优先 H5；`packages/consumer-core` 用纯 TS（不 import Vue/React），未来 Taro 小程序作为第二个壳消费同一核心。若后续发现壳间 UI 重复成为主要成本，可在评审后重新评估 Taro 同时出 H5，但核心包设计不变。

### 3.4 共享边界与依赖方向

```
apps/web-consumer (Vue3 H5 壳)      apps/miniapp (未来 Taro React 壳)
        │  └──────────┬──────────────┘        │
        ▼             ▼                       ▼
packages/consumer-core  ← 纯 TS：流程编排 / API service 接口 / query keys & query options /
（框架无关）               购物车与服务请求逻辑 / 金额与状态映射 / 实时事件协议 / 存储与传输适配接口
        │
        ▼
packages/shared  ← Zod schema / 类型 / 常量 / 错误码 / 金额工具 / Socket 事件名 / 状态标签（后端与所有前端共用）
        │
        ▼
apps/api（唯一事实源：/api/v1/consumer/* 与员工接口共用领域 service）
```

- `consumer-core` **禁止**依赖 Vue、Pinia、Taro、axios、Socket.IO 具体实现；这些通过 `HttpAdapter`、`StorageAdapter`、`RealtimeAdapter` 注入，由壳提供。
- `consumer-core` 可导出 TanStack Query 的 `queryOptions`（`@tanstack/query-core` 与框架无关，Vue Query 与 React Query 共用内核），壳各自用 `useQuery` 绑定。
- UI 不共享 `@restaurant/ui` 的桌面按钮/表格样式；移动端组件放 `apps/web-consumer/src/shared/ui`（后续若小程序复用设计规范，再抽 `packages/consumer-ui` 不急于建包）。
- **壳一致性保障**：`docs` 中的能力清单 + 对 `consumer-core` 的单元测试（购物车合并、金额、状态映射、事件 reducer）+ 针对同一套 API 契约测试；小程序上线前逐项对照 H5 验收单。

### 3.5 技术选型清单（web-consumer）

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 框架 | Vue 3.5 + Vite + TypeScript strict | 与 web-management 同基线，共享 `tsconfig.base.dom.json`、ESLint、Prettier |
| 样式/组件 | Tailwind CSS + 轻量自有移动组件（底部弹层、步进器、骨架屏、Toast）；必要时复用 `packages/ui` 的 Dialog 原语样式思路 | 不引重型桌面组件库；触控目标 ≥ 44px、安全区适配 |
| 路由 | Vue Router 4（history 模式） | 路径可分享；`/scan` 为公开入口，其余路径持游客会话 |
| 服务端状态 | TanStack Query（Vue Query） | 菜单、会话、购物车、订单；`queryKey` 全部带 `storeId/sessionId` |
| 客户端状态 | Pinia | 仅存游客令牌、当前会话引用、UI 开关（弹层/分类）；不把接口数据塞进 store |
| 请求 | Axios（壳内适配 `HttpAdapter`） | 统一拆 `{code,data,message}`；401 游客过期 → 回扫码提示；不自动跳员工登录 |
| 实时 | Socket.IO Client（H5） | 游客令牌握手；断线重连后全量拉 `GET /consumer/session` 对账 |
| 测试 | Vitest（核心/组件逻辑）+ Playwright（移动视口 E2E：扫码→菜单→共享购物车→下单→支付模拟） | API 侧集成测试（真实 PG）单独覆盖 |

---

## 4. 多门店设计

### 4.1 多门店模型与原则

系统是**单品牌连锁多门店**：总部（`org_units` 唯一 HQ）→ 门店；商品三层（品牌库 → 门店菜品 → 门店售价）已支持一店一价、一店一沽清。顾客端多门店原则：

1. **一码定店**：二维码内含 `storeId + tableId + HMAC 签名`，扫码后门店上下文由服务端验签确定，顾客无需也不可能选错店；一个会话、一份购物车、一笔订单永远只属于一个门店。
2. **门店上下文只读**：游客令牌签发时绑定 `storeId + sessionId`，之后所有接口只认令牌里的门店，请求体不得再传 `storeId` 覆盖；换台/并台只改会话的桌台，会话 id 与门店不变，令牌不失效。
3. **默认无门店选择页**：根路径 `/` 只显示品牌名与「请扫描桌台上的二维码」；P2 如要做「附近门店/门店列表」，再单独做公开门店目录与地址/定位，不混入桌码主流程。
4. **配置按门店隔离**：是否开放扫码点单、是否允许自助开台、在线支付开关、公告、暂停接单，全部是**门店级**配置；总部在 web-management 逐店/列表配置，店长可在 desktop 设置页快速开关/暂停。
5. **缓存与本地存储带门店/会话维度**：Query key 带 `storeId`、`sessionId`；本地游客令牌按 `sessionId` 建键；扫码切换到另一家店时清空上桌的购物车 UI 与查询缓存，杜绝串店串桌。
6. **报表口径**：订单新增 `source`（`STAFF` / `CUSTOMER_QR` / `CUSTOMER_MINI`），报表可按来源拆分「员工点单 / 顾客自助」；默认总营业额仍按门店汇总，不新增一套账。

### 4.2 门店公开信息与配置

公开门店信息直接取 `stores` 现有字段：`name`、`address`、`phone`、`business_hours`（自由文本仅展示，**不解析做营业时间拦截**）、`status`。新增门店级配置表（见 §8.2）：

| 配置项 | 默认 | 含义 | 修改入口 |
| --- | --- | --- | --- |
| `ordering_enabled` | `false` | 顾客扫码点单总开关；未开启时扫桌码提示「本店暂未开放在线点单，请找服务员点餐」 | web-management「顾客点单设置」；desktop 设置页可查看与开关（权限同 `kitchenPrintTiming`：`pos:cashier:write` 或 `store:config:write`） |
| `accepting_orders` | `true` | 营业高峰/打烊前**一键暂停接单**：已进会话可查看/支付，但不能新开台、加购或提交新订单；显示公告 | desktop 桌图/设置页快捷开关 + web-management |
| `allow_self_open` | `true` | 是否允许顾客扫码后自助开台（点人数即开）；关闭后必须由员工先在 desktop 开台，顾客扫码只能加入既有 OPEN 会话 | web-management / desktop 设置 |
| `online_pay_enabled` | `false` | 是否展示顾客端在线支付（依赖支付模块配置）；关闭时仅「到收银台/服务员处付款」 | web-management（超管/店长） |
| `announcement` | 空 | 门店公告（≤200 字，如「今日鲈鱼售罄」「扫码点单暂只支持堂食」） | web-management；desktop 可改短公告 |
| `consumer_ordering_hours_note` | 空 | 仅展示的提示文案，不参与逻辑 | web-management |

> 为什么默认关闭 `ordering_enabled`：菜单图片、价格、公告没配置好前，避免贴出桌码就暴露一个半成品页面；由店长/超管确认后逐店开启。

### 4.3 桌码与多壳入口

- 现有二维码内容为相对路径：`/scan?storeId=...&tableId=...&sig=...`（`buildTableQrScanPath`）。
- 新增 API 环境变量 `CONSUMER_APP_BASE_URL`（例：`https://order.example.com`，生产必填、开发默认 `http://localhost:5175`）；`GET /api/v1/table-sessions/qr/:storeId/tables/:tableId` 返回值新增 `scanUrl = CONSUMER_APP_BASE_URL + scanPath`，同时保留 `scanPath` 供 desktop 扫码枪解析（`parseTableQrScanPath` 已兼容带 host 的完整 URL，只取 `?` 后 query）。
- web-management 桌台管理页生成二维码时使用 `scanUrl`；desktop 扫码开台仍可扫旧路径/完整 URL。
- **一码两壳（未来小程序）**：微信支持配置「扫普通链接二维码打开小程序」，把 `https://order.example.com/scan` 前缀映射到小程序页面；用户用微信扫同一张桌码，微信识别规则后直接打开小程序页面并带上原链接（`q` 参数），未配置/未安装/未通过时仍落 H5。小程序在该页调用与 H5 相同的 `POST /consumer/qr/resolve` 完成进入。前提：域名已 ICP 备案、在小程序后台配置校验文件与规则（需后续小程序上线时办理）。
- 桌码签名密钥 `QR_TOKEN_SECRET` 维持现状（生产强制非默认值）；轮换密钥等价于全部门店重贴桌码，不轻易做。二维码本身不授权资金操作，只用于定位门店与桌台；真正的授权是服务端校验后签发的游客令牌。

### 4.4 门店级暂停与异常状态

| 场景 | 顾客端表现 | 服务端 |
| --- | --- | --- |
| 门店 `status != ACTIVE` 或 `ordering_enabled=false` | 扫码页提示「本店暂未开放扫码点单，请联系服务员」，不展示菜单 | resolve 返回 409/403 业务码 `CONSUMER_ORDERING_DISABLED` |
| `accepting_orders=false`（暂停接单） | 菜单页顶部公告条「暂停接单中」，购物车提交按钮禁用并解释；已有订单可查看/支付 | 新开台/加购/提交订单返回 409 `CONSUMER_ORDERING_PAUSED` |
| 桌台停用（`DINING_TABLE.status=DISABLED`） | 「该桌台已停用，请联系服务员」 | resolve 409，沿用既有扫码开台文案 |
| 该桌 `SETTLED` 待清台 | 「该桌正在结账清台，请稍候或联系服务员」，不创建新会话 | resolve 409 `TABLE_PENDING_CLEAN`（沿用现有） |
| 会话 `CLOSED` / `ABANDONED` | 全屏遮罩「本次用餐已结束，如重新入座请重新扫码」；禁用购物车/下单 | 所有游客接口 409/401 业务码 `SESSION_ENDED` |
| 后厨沽清 | 菜单菜品置灰「售罄」，购物车里已加的同款标记「已售罄，请移除」 | 菜单实时返回；提交时逐项重新校验（沿用订单核心） |

---

## 5. 业务流程与状态

### 5.1 主流程（先吃后付门店 `ON_ORDER`，P0 无在线支付版）

```
顾客扫桌码 /scan?storeId&tableId&sig
  └─ POST /consumer/qr/resolve（验签 HMAC → 门店/桌台校验 → 配置校验）
        ├─ 该桌已有 OPEN 会话 → 直接加入（created=false），签发游客令牌
        ├─ 该桌 SETTLED → 提示待清台，不进入
        ├─ 无会话 & allow_self_open=true → 展示人数点选（1–12+ 手输）
        │     └─ POST /consumer/qr/resolve { partySize } → 创建 QR 会话（source=QR, opened_by=null, 顾客自助）
        └─ 无会话 & allow_self_open=false → 「请先告知服务员开台」
  └─ 进入菜单页（持游客令牌）
        ├─ 浏览菜单 / 规格弹窗 / 加入共享购物车（实时同步同桌）
        ├─ 购物车页核对 → 提交订单（opId 幂等）
        │     └─ 服务端事务：锁会话→校验 OPEN/接单中→逐项校验在售/沽清→抽取订单核心算价→写订单(source=CUSTOMER_QR)
        │           → 清空购物车 → 按门店 kitchen_print_timing 出后厨单（ON_ORDER 立即出）→ 提交后推送门店事件
        └─ 订单/进度页：本桌汇总 + 每轮订单卡片 + 「继续加菜」
  └─ 用餐结束：到收银台/服务员处结账（desktop 收款）或（P1）线上支付
        └─ 收银台收款 → 出结账单；全部收清 → 结账（SETTLED，顾客端显示「已结账待清台」）
              └─ 若顾客临时加菜：可在顾客端发起（若门店允许 reopen 由员工确认）或由员工「继续加菜（重新开台）」→ 会话回 OPEN
        └─ 清台（CLOSED）→ 顾客页失效，新客扫码开新会话
```

### 5.2 先付后吃门店（`ON_PAY`）与在线支付

| 门店 `kitchen_print_timing` | 顾客提交订单后（未付） | 线上支付成功后（P1） | 到收银台付款后（员工收款） |
| --- | --- | --- | --- |
| `ON_ORDER` 落单即出后厨单 | 立即建 `KITCHEN` 任务并下发出纸；订单 `CREATED`；顾客端提示「已下单，后厨已收到」 | 订单 `CREATED→PAID`，扣库存、建 `RECEIPT`（后厨单按 `bizNo` 判重不重打），推 KDS | 同线上支付的员工版：`payOrder`（不再重复后厨单） |
| `ON_PAY` 收款后出后厨单 | 不打印、不出后厨；订单 `CREATED`；顾客端提示「请支付后通知后厨制作」（若门店未开在线支付 → 「请到收银台付款」） | 订单 `PAID`，扣库存、建 `KITCHEN + RECEIPT`，推 KDS | `payOrder` 收款同事务补建 `KITCHEN + RECEIPT` |

- 顾客端提交按钮文案随门店口径变化：
  - `ON_ORDER`：「提交订单（后厨立即出单）」；
  - `ON_PAY` + 在线支付可用：「提交并支付」；
  - `ON_PAY` + 在线支付未开：「提交订单（请到收银台付款）」。
- 已有桌会话内可能存在员工代点单：顾客端展示整桌汇总（各轮订单、已收/未收合计），线上支付仅支持**对单笔未付订单全额支付**（与现有 `payOrder` 一单一次全额收款一致）；整桌合并付、AA 留给收银台或二期。
- **重要依赖（KDS 现状）**：现有 KDS 工单只取 `PAID/PREPARING`，`ON_ORDER` 的未收款 `CREATED` 单虽然已打后厨单，但不会出现在 KDS 大屏。P0 顾客端进度只展示订单级状态（`CREATED`=已下单 / `PAID/PREPARING`=后厨制作中 / `COMPLETED`=已完成 / `CANCELLED`=已取消），**不承诺逐菜进度**；逐菜进度（P1/P2）需先把 KDS 接单口径与「出单时机」解耦（见 §10.3）。

### 5.3 同桌多人共享购物车

对齐《业务场景与领域设计》§6.4：

- **挂在桌会话上**：`session_carts(session_id)` + `session_cart_items`，不属于某个人；任何同桌游客（同一会话的游客令牌）都能增删改。
- **服务端为唯一事实源**：客户端本地只保留「未提交的输入态」（如规格弹窗、备注草稿），购物车以服务端返回为准；每次修改走命令式接口（见 §8.3），服务端按序处理并递增 `version`，通过 Socket.IO 向 `session:{id}` 广播 `consumer:cart:updated`（含完整购物车与 version）。
- **弱网与重试幂等**：每个写命令带客户端生成的 `opId`（UUID）；服务端在 `session_cart_ops(op_id PK)` 记录，重放同一 `opId` 直接返回当前购物车，不重复累加。加购/改数量用「加/减/设为」语义（如已有同配置行则合并），不做客户端整单覆盖，避免同桌两人改不同菜互相覆盖。
- **实时体验**：另一位同桌加菜时，本机购物车角标/行项即时更新，并短暂提示「同桌刚加了 1 份 XX」；提交时服务端事务锁会话行并校验购物车 `version`，提交成功后清空购物车并广播，「同桌 A 已提交第 N 轮」。
- **并发提交**：两个同桌同时点提交——会话行 `FOR UPDATE` 串行化；先到者成功并把购物车清空、版本递增；后到者要么拿到空车（返回 409 `CART_EMPTY`），要么 `version` 不匹配返回 409 `CART_CHANGED`，前端刷新展示「已被同桌提交」并进入订单页。**绝不重复生成两笔相同订单**。
- **失效清理**：会话 `SETTLED`/`CLOSED`/`ABANDONED` 后购物车只读并随会话归档；定时任务或清台时清理空车；`session_cart_ops` 保留 24h 即可。
- **员工侧可见性**：P0 desktop 不展示顾客购物车内容（顾客还没提交，不算订单）；P2 可在桌图/点单页显示「顾客购物车 3 件（未提交）」，减少服务员重复问单。

### 5.4 订单提交与「第 N 轮」

- 订单号、轮次展示沿用现有订单号 `SO-YYYYMMDD-XXXX`；顾客端订单卡片显示「第 1 轮 / 第 2 轮 · 加菜」（按会话内订单创建顺序编号，不新增库字段，读模型计算）。
- 订单行快照/规格/选项/称重规则与员工点单完全一致（`order_items` 已有 `sku_name`、`modifiers_snapshot`、`pricing_type`、`weight` 等）；**称重商品在 P0 顾客端不提供自助下单**（菜单展示但置「称重菜，请找服务员点单」，避免顾客随意填重量）；后续如开放，可限定整数重量/档位或由员工确认。
- 提交成功后：
  - 按门店出单时机建后厨任务（`ON_ORDER` 立即出）；
  - 向门店员工房间推送 `consumer:order:created`（desktop 收到后弹提示「A01 顾客自助下单 2 道 · ¥86.00」并刷新桌图/订单/会话；KDS 仍在收款/或 KDS 口径解耦后触发）；
  - 顾客端收到 `consumer:order:updated` 与会话汇总刷新。

### 5.5 顾客端可见的退菜/售后/异常

- 顾客端**不提供**自助取消已提交订单、自助退菜/退款（金额与责任动作仍由门店员工在 desktop 执行：未收款划菜、已收款售后退菜/整单退款，均已实现）。
- P1 增加「退菜申请 / 呼叫服务员 / 催菜」：写 `service_requests` 并推 `consumer:service:requested` 到门店房间（desktop 顶栏铃铛/弹 toast；KDS 或 P1 服务员 APP 处理）；员工处理后更新请求状态，顾客端显示「服务员已收到 / 已处理」。退菜结果仍走员工现有 `voidOrderItem` / 售后流程，顾客端订单里展示有效数量/金额与「已退 ×n」「已退整行」标签（隐藏员工姓名与内部备注原因，只展示已退事实与金额）。
- 员工操作（划菜/售后退款/重新开台/结账/清台）后：广播 `consumer:session:updated` / `consumer:order:updated`，顾客端实时刷新净额、应收/已付状态、会话状态。
- 线上支付后的退款（P1）：由员工发起 `RETURN_ITEM` / `REFUND` 时，若原支付为在线渠道，售后金额原路退回；顾客端显示「退款处理中 / 已退回」；详见 §9.5。

### 5.6 会话状态与顾客端呈现

| 会话状态 | 顾客端 | 行为 |
| --- | --- | --- |
| `OPEN` | 正常点单/加菜/查看 | 可加购/提交（`accepting_orders=true` 时） |
| `SETTLED` | 顶部提示「已结账，待清台」；购物车提交锁定；显示账单已结清/未结清 | 若员工点「继续加菜（重新开台）」→ 收到事件回到 `OPEN` 可继续加菜；P1 可提供「申请加菜」按钮（生成服务请求由员工确认 reopen） |
| `CLOSED` | 全屏结束页「本次用餐已结束，欢迎再次光临」 | 令牌失效；重新扫码才可开新会话 |
| `ABANDONED` | 同结束页（幽灵会话 30 分钟无落单自动关闭） | 需重新扫码 |

---

## 6. 信息架构与页面交互（H5）

### 6.1 路由与页面

| 路由 | 页面 | 说明 |
| --- | --- | --- |
| `/` | 引导页 | 品牌名 + 「请扫描桌台上的二维码点单」；非扫码进入不提供选店 |
| `/scan` | 扫码落地页 | 解析 `storeId/tableId/sig` → resolve；展示加载/验签失败/门店未开放/待清台/需人数点选等分支；成功后 `replace` 到 `/s/:sessionId/menu` |
| `/s/:sessionId/menu` | 菜单点餐页 | 左分类 + 右菜品列表；顶部门店/桌号/人数/公告；底部购物车悬浮栏（件数+合计+去购物车/提交）；菜品规格弹窗；售罄置灰 |
| `/s/:sessionId/cart` | 购物车（全屏底部抽屉或独立页） | 共享购物车列表（配置/备注/数量步进/合计/整单备注）；「提交订单」；显示第几轮与同桌同步状态 |
| `/s/:sessionId/orders` | 本桌订单/进度 | 汇总卡片（已点 N 道、已上桌/制作中/已下单、合计/已付/待付）；逐轮订单卡片（明细、状态、支付按钮）；「继续加菜」回到菜单；服务请求按钮 |
| `/s/:sessionId/pay/:orderId` | 支付页/弹层（P1） | 选择支付方式 → 调起支付 → 结果以服务端为准（处理中/成功/失败/超时）；微信内跳转授权与回跳处理 |
| `/s/:sessionId/info` | 门店信息 | 门店名/地址/电话/营业时间/公告（外链拨号可选）；「联系服务员」 |
| `*` | 兜底 | 无效桌码/会话不存在 → 引导重新扫码 |

> 移动端固定底部安全区；桌面浏览器打开时居中限宽 480–560px，保持手机布局，不做响应式后台布局。

### 6.2 页面要点

**扫码落地页 `/scan`**

- 状态机：`解析参数 → 验签/门店校验中 → [需人数] → 开台/进入中 → 成功跳转`；失败按业务码给明确中文提示与「重新扫码/联系服务员」。
- 人数点选：`1–12` 大按钮 +「12 人以上」手输（1–99，沿用 `TABLE_SESSION_QUICK_PARTY_SIZES` / `TABLE_SESSION_PARTY_SIZE_MAX`）；默认 2 人；一桌已有 OPEN 会话时**不显示**人数选择，直接加入。
- 若浏览器剪贴板/URL 带旧桌码，`/scan` 只认 query 参数，不信任本地缓存的旧会话（旧令牌对应会话若仍 OPEN 且同店同桌可直接复用，否则重新 resolve）。

**菜单页（核心）**

- 顶栏：门店名、桌号徽标（`A01 · 4 人`）、公告条（可关闭，当次会话记住）；右侧「订单/进度」入口带未读提示。
- 左栏分类锚点（`全部/热销?/分类…`，P0 按商品分类+「全部」）；右栏菜品卡片：图片（无图用首字/插画占位）、名称、简介截断、价格、规格/起售标记、沽清蒙层「售罄」。
- 点击菜品：
  - 无规格/选项 → 直接加入购物车（+1），按钮气泡反馈；
  - 有规格/选项 → 底部规格弹窗（单选 SKU、单选/多选/必选选项组、数量步进、口味备注 ≤100 字、实时价格预览，价格仅展示，提交以服务端为准）。
  - 称重菜 → P0 禁用加购，展示「称重菜请找服务员点单」；员工在 desktop 可正常下单。
- 菜品售罄与菜单实时性：进入页面拉全量菜单（分类+菜品+规格选项），Socket `consumer:menu:changed` 或 30s 轮询刷新；正在浏览的规格弹窗若 SKU/选项被停用，提交加购时服务端返回业务错误并提示刷新。
- 底部购物车栏：`已选 N 件 · 合计 ¥X`，按钮「去购物车」；有未提交内容时随版本更新闪烁提示。

**购物车页**

- 行项：菜名、规格/选项、单价、数量步进（−/数量/＋）、口味备注（行内编辑）、删除；同配置同备注合并数量；不同备注分行。
- 服务端返回 `unavailableItems`（加购后菜品被沽清/下架）时置顶红色卡片「以下菜品已售罄，请移除后提交」，提交按钮禁用并显示原因。
- 底部：整单备注（≤200 字，沿用订单备注上限）、合计、提交按钮（文案按 §5.2）；提交中禁用 + loading；返回 409 时按原因提示（购物车变化、会话已结账、暂停接单、售罄、商品变价等），刷新购物车/会话。
- 同桌动态：头部小字「同桌 3 人正在一起点」或最近操作提示（不暴露游客身份，仅匿名）。

**订单/进度页**

- 顶部汇总（P0 订单级）：本桌已下单 N 轮 / 合计 ¥X / 已付 ¥Y / 待付 ¥Z；状态汇总（已下单、制作中、已完成的数量——按订单状态折算，不假装逐菜状态）。
- 订单卡片：第 N 轮（加菜标）、下单时间、菜品明细（有效数量/金额；「已退×n」「已退整行」；规格/选项/备注）、订单状态标签、已收款时支付方式（现金/微信/支付宝——不显示员工姓名）、待付且有在线支付时「去支付」。
- 底部操作：本桌仍 `OPEN` 且接单中 →「继续加菜」回菜单；`SETTLED` → 提示待清台；「呼叫服务员」「催菜」(P1) 图标按钮。
- 售后/优惠：若门店做了整单退款/折扣，显示「已退/优惠 -¥X」「净额 ¥Y」；不展示内部原因与操作人。

**支付页/弹层（P1）**

- 展示应付金额、倒计时（支付意图有效期，默认 15 分钟）；支付方式按运行环境给出（微信内 JSAPI、微信外微信 H5/支付宝 WAP），不可用渠道隐藏/置灰并说明原因。
- 支付中禁止重复点击（按钮禁用 + 每次点击同 `opId` 或复用未过期支付意图）；从微信/支付宝返回后**不直接信客户端结果**，调用 `POST /consumer/pay-intents/:id/sync` 查单并轮询订单状态，展示「支付处理中…」；失败/关闭可重新发起或改为「到收银台付款」。
- 支付成功页：订单号、金额、支付方式、「后厨已收到 / 请到收银台」提示、返回订单页按钮。

### 6.3 交互与可用性细则

- 无强制登录、无手机号收集；不弹权限申请。P1 在线支付需要微信 openid 时，仅在点击微信支付时做静默 OAuth（`snsapi_base`），不获取头像昵称。
- 单手操作：主操作按钮固定底部安全区上方（`padding-bottom: env(safe-area-inset-bottom)`）；数量步进器最小 44×44；弹层不超过屏高 85% 可滚动。
- 加载：首屏骨架屏（分类+菜品卡片）；提交/支付按钮 loading 防重复；网络异常统一错误条 + 重试，保留本地未提交草稿（不缓存已提交订单状态）。
- 刷新/重进：`/scan` 进入时若本地有同 `storeId+tableId+sessionId` 的有效游客令牌且会话仍 OPEN，可直接免人数选择进入；否则重新 resolve（同桌已开台时自动加入）。
- 微信内置浏览器：处理字体缩放（`-webkit-text-size-adjust`）、底部工具栏遮挡、`WeixinJSBridge` 就绪事件；iOS 安全区；禁用下拉橡皮筋导致误触（必要时 `overscroll-behavior`）。
- 文案：不使用「购物车结算」等电商词造成先付误解；区分「提交订单」「去支付」「到收银台付款」「已结账待清台」；所有金额由服务端返回，前端 `formatMoney` 仅格式化。
- 可访问性：对比度、字体不随系统放大溢出（关键按钮不截断）、无纯图标无 aria 按钮。

---

## 7. 前端工程架构

### 7.1 目录规划（拟新增）

```
apps/
  web-consumer/                     # 顾客扫码点单 H5（Vue3 + Vite + TS）
    src/
      modules/
        scan/                       # /scan 落地、人数点选、resolve
        menu/                       # 分类、菜品列表、规格选项弹窗
        cart/                       # 共享购物车、提交订单
        order/                      # 本桌订单/进度、售后展示
        pay/                        # 支付方式、调起支付、查单轮询（P1）
        session/                    # 会话页头、公告、结束遮罩、服务请求（P1）
      shared/
        ui/                         # 移动组件：BottomSheet、Stepper、Price、Skeleton、Toast 等
        adapters/                   # axios HttpAdapter / localStorage StorageAdapter / socket RealtimeAdapter
        router/                     # /、/scan、/s/... 路由与守卫（令牌/会话失效处理）
      styles/                       # 设计 token（颜色/间距/圆角/字体，移动端）
      main.ts / App.vue
  miniapp/                          # 未来：Taro(React) 壳，仅 UI + 适配器，消费 consumer-core
packages/
  consumer-core/                    # 纯 TS 领域核心（Vue/React 均不依赖）
    src/
      api/                          # ConsumerApi 接口 + createConsumerApi(http) 服务方法（基于 shared schema）
      queries/                      # queryKeys、queryOptions（menu/session/cart）
      cart/                         # 本地乐观辅助、行合并 key、金额/可售判断工具（规则镜像 shared）
      session/                      # 状态映射、轮次计算、错误码到中文提示
      realtime/                     # 事件类型、reducer（把 socket 事件落到 query cache 更新计划）
      adapters/                     # HttpAdapter / StorageAdapter / RealtimeAdapter 接口定义
  shared/                           # 扩展：consumer DTO/storage/cart/order source/错误码/事件名
```

### 7.2 状态与数据流

- **服务端状态（TanStack Query）**：
  - `["consumer", storeId, sessionId, "session"]`：会话/本桌汇总/订单（socket 事件与 15s 兜底轮询失效）；
  - `["consumer", storeId, sessionId, "cart"]`：服务端购物车（commands 成功直接 setQueryData；socket `cart:updated` 直接替换）；
  - `["consumer", storeId, "menu"]`：菜单（进入拉全量，`staleTime: 60_000`，socket `menu:changed` / 30s 轮询失效）；
  - 不把以上数据复制进 Pinia。
- **客户端状态（Pinia）**：`consumerSessionStore`（游客令牌、storeId/sessionId、游客 guestId、连接状态、是否显示公告）；`uiStore`（弹层、分类选中、spec 草稿、提交中）；令牌持久化由 `StorageAdapter` 落到 `localStorage`（键 `consumer_guest:<sessionId>`；登出/会话结束/切换扫码时清理）。
- **命令流**：组件 → `consumer-core` 的 `cartService.addItem(...)` → HTTP `POST /consumer/cart/items`（带 `opId`）→ 成功写入 cache 并触发广播；失败按错误码回滚乐观 UI（如有）并提示。
- **实时流**：`RealtimeAdapter.connect({ token })` → 服务端 `socket:ready` → 订阅事件；`consumer-core/realtime` 把事件转成 cache 操作；断线期间不丢业务（HTTP 始终可用），重连成功先全量 `invalidateQueries` 再恢复实时；H5 页面切后台（`visibilitychange`）恢复时主动 refetch 一次。
- **错误处理**：`HttpAdapter` 统一拆包、按 `code` 抛出类型化 `ConsumerApiError`；`consumer-core` 维护 `code → 用户文案` 映射（如 `CART_CHANGED`、`TABLE_PENDING_CLEAN`、`SESSION_ENDED`、`CONSUMER_ORDERING_PAUSED`、`ORDER_ALREADY_PAID`）；401/令牌失效 → 清令牌、提示「页面已过期，请重新扫码」并跳 `/scan` 说明页（不自动用 URL 刷新死循环）。

### 7.3 `consumer-core` 与 `shared` 的职责划分

| 内容 | 放哪 | 原因 |
| --- | --- | --- |
| 所有 DTO/Zod schema、错误码、状态/文案常量、金额与有效量额工具、Socket 事件名 | `packages/shared` | 后端与所有端单一事实源，Zod 校验前后端共用 |
| 接口调用函数签名与实现（基于注入的 HttpAdapter）、query keys/options、购物车合并/轮次/状态映射、事件 reducer、错误码文案 | `packages/consumer-core` | 两个壳共享；纯 TS 可单测，不绑定框架 |
| HTTP 适配、存储、Socket 连接、路由、页面/组件、调起支付 API | 各壳（web-consumer / 未来 miniapp） | 容器差异所在 |
| UI 基础组件 | `apps/web-consumer/src/shared/ui`（未来抽 `packages/consumer-ui` 若确实复用） | Vue 与 Taro React UI 不强行共享 |

### 7.4 性能与兼容

- 首屏目标：4G 中端机首屏可交互 < 2.5s；首包 gzip 预算 ≤ 200KB（Vue 运行时 + 路由 + 首屏页面；支付/规格弹层/订单页按路由懒加载）；不使用 ECharts/表格等重依赖。
- 菜单图片：后端 `imageUrl` 为远程地址时加 CDN/缩略策略（P0 可用 CSS 占位与懒加载 `loading="lazy"`，避免一次性加载大图）；列表渲染不做虚拟滚动（单店菜品量级 ≤ 数百，按分类分段渲染即可）。
- 浏览器支持：微信内置浏览器（iOS/Android）、iOS Safari 14+、Android Chrome 90+；构建 target 与现有 web-management 对齐；不依赖新 CSS 特性做兜底。
- 缓存策略：菜单接口返回 `ETag`/`version`（可由 `MAX(updated_at)` 或门店菜单版本号生成），`If-None-Match` 304 减少弱网流量；`index.html` 不缓存、静态资源内容哈希长缓存（Nginx 配置另定）。
- 离线/弱网：所有写操作可安全重试（`opId`）；提交订单/加购失败提示「网络不稳定，请重试」，不产生半提交状态。

---

## 8. 后端接口与数据设计

### 8.1 模块划分与挂载

新增后端业务域（按竖切惯例，文件带模块前缀）：

```
apps/api/src/modules/consumer/          # C 端公开入口域
  consumer.route.ts                     # /api/v1/consumer/*（公开 resolve + 游客鉴权路由）
  consumer.controller.ts                # 入参 Zod 解析 + 响应
  consumer.service.ts                   # 菜单/会话读模型、resolve 编排
  consumer-cart.service.ts              # 共享购物车命令 + 实时广播
  consumer-order.service.ts             # 从购物车提交订单（复用订单核心事务）
  consumer.schema.ts / consumer.repo.ts / consumer.index.ts
  consumer.config.service.ts            # 门店顾客点单配置读写（员工端配置也走 store 或 consumer 门面）
apps/api/src/modules/payment/           # 在线支付域（P1）
  payment.route.ts / payment.controller.ts / payment.service.ts
  payment.wechat.service.ts / payment.alipay.service.ts / payment.repo.ts / payment.table.ts / payment.index.ts
```

- 在 `app.ts` 挂载 `app.use(`${api}/consumer`, consumerRouter)`；支付回调 `app.use(`${api}/payments`, paymentCallbackRouter)`（需要 raw body 验签，见 §9.4）。
- 跨模块只走 `xxx.index.ts`：`consumer` 依赖 `session`（验签/开台/会话查询）、`store`（门店/菜单/配置）、`order`（下单核心/读模型/收款核心）、`print`（任务触发已封装在 order）、`kds` 事件推送；不直接 import 对方 repo。
- **公开 resolve 路由不挂员工 `authenticate`**；游客路由挂新中间件 `authenticateGuest`；其它员工路由保持不变。

### 8.2 数据库变更（拟）

> 实现时因主线已占用 0026–0028，迁移顺延编号（当前 `0029`/`0030`）：`0029_consumer_ordering.sql`（P0）、后续 `00xx_payment.sql`（P1）。金额统一 `numeric(10,2)`，与现有库一致。

```sql
-- 1) 门店级顾客点单配置
CREATE TABLE store_consumer_settings (
  store_id          uuid PRIMARY KEY REFERENCES stores(id),
  ordering_enabled  boolean NOT NULL DEFAULT false,   -- 总开关（默认关闭，逐店开启）
  accepting_orders  boolean NOT NULL DEFAULT true,    -- 暂停接单（高峰期一键关）
  allow_self_open   boolean NOT NULL DEFAULT true,    -- 允许顾客扫码自助开台
  online_pay_enabled boolean NOT NULL DEFAULT false,  -- P1：展示在线支付
  announcement      varchar(200),
  updated_by        uuid REFERENCES employees(id),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- 2) 同桌共享购物车（服务端事实源）
CREATE TABLE session_carts (
  session_id uuid PRIMARY KEY REFERENCES table_sessions(id) ON DELETE CASCADE,
  store_id   uuid NOT NULL REFERENCES stores(id),
  version    integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE session_cart_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id       uuid NOT NULL REFERENCES session_carts(session_id) ON DELETE CASCADE,
  store_goods_id   uuid NOT NULL,
  sku_id           uuid,
  option_ids       jsonb NOT NULL DEFAULT '[]'::jsonb,
  quantity         integer NOT NULL CHECK (quantity >= 1 AND quantity <= 999),
  remark           varchar(100),
  created_by_guest uuid,                     -- 匿名 guestId，仅审计/提示同桌
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cart_items_session ON session_cart_items(session_id);

-- 3) 购物车命令幂等记录（24h 可清理）
CREATE TABLE session_cart_ops (
  op_id      varchar(64) PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4) 订单来源与匿名创建人
ALTER TABLE orders ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE orders ADD COLUMN source varchar(16) NOT NULL DEFAULT 'STAFF';
ALTER TABLE orders ADD COLUMN guest_id uuid;
ALTER TABLE orders ADD COLUMN client_request_id varchar(64);
ALTER TABLE orders ADD CONSTRAINT chk_orders_source
  CHECK (source IN ('STAFF','CUSTOMER_QR','CUSTOMER_MINI'));
CREATE UNIQUE INDEX uq_orders_client_request
  ON orders(store_id, client_request_id) WHERE client_request_id IS NOT NULL;
```

- `session_cart_items` 存「选择」（`store_goods_id/sku/option_ids/quantity/remark`），**不存价格**；购物车预览与提交都按当前菜单实时算价。
- 订单 `source` 默认 `STAFF` 兼容历史与员工端；`client_request_id` 为提交幂等键（同一门店内唯一）。`orders.created_by` 变可空后，`order.mapper` / `orderSchema.createdBy` 改为 `string | null`，并输出 `source`、`createdByName`（空则「顾客自助」）；desktop/web-management 的表格与类型同步适配。
- 历史 `operation_logs`、打印任务、库存、售后表无需改结构；仅打印/展示时对 `operatorName` 为「顾客自助」做兼容（现有 `SELF_SERVICE_NAME` 常量已定义）。

### 8.3 接口清单（`/api/v1/consumer`）

> 统一响应信封 `{ code, data, message }`；错误码新增到 `packages/shared`（见 §8.6）。所有金额在响应中为数字（元，两位小数），计算在服务端。

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `/qr/resolve` | 公开 + 限流 | 入参 `{ storeId, tableId, signature, partySize? }`；验签/门店/桌台/配置校验；已有 OPEN 会话直接返回 `{ guestToken, guestId, expiresAt, session, created:false }`；无会话且未传 `partySize` → `{ needPartySize:true, store:{name,address,phone,businessHours}, table:{name,zone,capacity} }`（不创建会话）；传 `partySize` 且 `allow_self_open=true` → 创建 QR 会话（`source=QR, openedBy=null, openedByName=顾客自助`）并返回令牌；`allow_self_open=false` → 409 `SELF_OPEN_DISABLED` |
| GET | `/session` | 游客 | 当前会话读模型 `ConsumerSession`（见下）：门店公开信息、桌台、状态、人数、汇总、订单、售后汇总、配置只读（`acceptingOrders/onlinePayEnabled/announcement/printTiming`）；不包含员工姓名/ID 等内部字段 |
| GET | `/menu` | 游客 | 门店菜单：分类 + 在售/沽清商品（`storeGoodsId`、名称、图片、描述、价格、单位、`pricingType`、`skus[]`、`optionGroups[]`、`status`、`soldOut`）；P0 标记并置灰称重商品（提供 `orderable:false` 与提示），不阻止员工端点单 |
| GET | `/cart` | 游客 | 返回服务端共享购物车 `ConsumerCart`（`version`、行项及实时单价/小计、`unavailableItems`、`totalAmount`、`itemCount`） |
| POST | `/cart/items` | 游客 | body `{ opId, storeGoodsId, skuId?, optionIds?, quantity, remark? }`；校验商品在售/规格/选项（复用订单校验函数）；同配置同备注合并数量；返回最新购物车；事务锁 `session_carts` 行并 `version+1`；广播 `consumer:cart:updated` |
| PATCH | `/cart/items/:itemId` | 游客 | body `{ opId, quantity?, remark? }`；数量为 0 等价删除；返回最新购物车 |
| DELETE | `/cart/items/:itemId` | 游客 | query `opId`；删除行；返回最新购物车 |
| DELETE | `/cart` | 游客 | query `opId`；清空购物车（请求「清空」不常见，可仅保留给「重置」） |
| POST | `/orders` | 游客 | body `{ opId, remark? }`；把当前购物车整单提交为订单（见 §8.5 事务）；返回 `ConsumerOrder`；重复 `opId` 返回原订单（幂等） |
| POST | `/service-requests`（P1） | 游客 | body `{ opId, type: "CALL_WAITER" \| "URGE" \| "VOID_REQUEST", orderId?, orderItemId?, reason? }`；写 `service_requests`，广播 `consumer:service:requested` 给门店员工端 |
| GET | `/service-requests`（P1） | 游客 | 本会话请求列表与状态（用于按钮置灰/展示「已处理」） |
| POST | `/orders/:orderId/pay-intents`（P1） | 游客 | body `{ channel }`；创建/复用支付意图，返回调起参数（或 H5 跳转 URL）与 `expiresAt`；同一订单已有成功支付 → 409 `ORDER_ALREADY_PAID`；订单已取消 → 409 |
| POST | `/pay-intents/:id/sync`（P1） | 游客 | 前端支付返回后触发主动查单（服务端限频：同一支付意图 2s 内最多一次渠道查询）；返回最新支付/订单状态 |
| POST | `/payments/callback/:channel`（P1，公开） | 渠道验签 | 微信/支付宝异步通知；不挂游客/员工鉴权；独立 raw body 验签；返回渠道要求的成功/失败报文（见 §9.4） |

**`ConsumerSession` 读模型（示意）**

```ts
interface ConsumerSession {
  id: string; storeId: string; tableName: string; zone: string | null;
  status: "OPEN" | "SETTLED" | "CLOSED" | "ABANDONED";
  partySize: number; openedAt: string; settledAt: string | null;
  store: { name: string; address: string | null; phone: string | null; businessHours: string | null };
  settings: { acceptingOrders: boolean; onlinePayEnabled: boolean; announcement: string | null };
  totals: { totalAmount: number; paidAmount: number; unpaidAmount: number; netAmount: number; adjustmentAmount: number };
  rounds: Array<{
    orderId: string; orderNo: string; roundNo: number; isAddOn: boolean;
    status: "CREATED" | "PAID" | "PREPARING" | "COMPLETED" | "CANCELLED";
    totalAmount: number; netAmount: number; paidAmount: number;
    paymentMethod: "CASH" | "WECHAT" | "ALIPAY" | "CARD" | "OTHER" | null;
    source: "STAFF" | "CUSTOMER_QR" | "CUSTOMER_MINI";
    createdAt: string;
    items: Array<{
      id: string; goodsName: string; skuName: string | null; optionNames: string[];
      quantity: number; effectiveQuantity: number; voidedQuantity: number;
      unitPrice: number; lineAmount: number; effectiveAmount: number;
      remark: string | null; fulfillStatus?: string; // P1 逐菜进度
    }>;
    adjustments: Array<{ type: string; amount: number }>; // 不暴露操作人/内部备注
  }>;
}
```

- 与员工接口的差异：**不返回** `createdBy/paidBy/审计字段原值/员工姓名/成本/内部备注原因/其他会话`；只返回本会话与必要展示字段。`roundNo` 按会话内订单按 `createdAt` 升序计算，`isAddOn = roundNo > 1`。

### 8.4 游客凭证与鉴权

- 新增 `GUEST_JWT_SECRET`（≥32 字节随机，生产必填，禁止复用员工 `JWT_SECRET`）；游客令牌 JWT claims：
  ```json
  { "typ": "guest", "sub": "<guestId uuid>", "storeId": "<uuid>", "sessionId": "<uuid>", "iat": 0, "exp": 0 }
  ```
- **不把 `tableId` 写进令牌**：换台/并台后令牌继续有效，桌号从会话实时读取；所有接口以 `sessionId` 查会话并校验 `session.storeId === token.storeId` 且会话状态允许。`exp` 建议 4 小时（覆盖长时间用餐；员工 reopen 不换令牌；会话 `CLOSED/ABANDONED` 立即失效，由服务端状态校验兜底）。
- 中间件 `authenticateGuest`：解析 `Authorization: Bearer` → 用 `GUEST_JWT_SECRET` 验签且 `typ === "guest"` → 注入 `ctx.guest = { guestId, storeId, sessionId }`；员工 access token（`typ: "access"`，`JWT_SECRET` 签发）因密钥与 `typ` 均不符被拒；员工接口现有 `verifyAccessToken` 只认 `typ === "access"`，游客令牌同样无法调用员工接口（`apps/api/src/core/auth/jwt.ts`）。
- 存储：H5 `localStorage`（键 `consumer_guest:<sessionId>`，值 `{ token, expiresAt, guestId }`）；不放 URL query、不写 Cookie（避免 CSRF 与分享链接泄露）；重扫同会话重新签发（`guestId` 可复用本地随机 id 或重新生成，无个人身份含义）。
- Socket 握手：`auth.token = guestToken`；网关识别 `typ=guest` 后只允许加入 `session:{sessionId}` 与 `consumer-store:{storeId}` 两个只读房间；禁止加入 `store:{storeId}` 员工 Room、禁止 `join-store` / 打印客户端事件。

### 8.5 关键事务与并发

**A. 提交订单（`POST /consumer/orders`）**

```
1. 游客鉴权 → 取 guestId/storeId/sessionId、opId
2. 幂等快速路径：查 orders WHERE store_id=? AND client_request_id=? → 已存在则直接返回该订单（200，不再执行）
3. 开事务：
   a. SELECT * FROM table_sessions WHERE id=? FOR UPDATE  （与员工开台/并台/结账/清台/划菜/reopen 串行）
   b. 校验会话属于令牌门店且 status='OPEN'；读 store_consumer_settings：ordering_enabled、accepting_orders 必须为真
   c. SELECT * FROM session_carts WHERE session_id=? FOR UPDATE；为空 → 409 CART_EMPTY
   d. 读购物车行 → 复用订单核心校验（商品属于本店、商品 ENABLED、store_goods ON_SALE/非 SOLD_OUT、SKU/选项规则、计价）并构造 items
   e. 在事务内再次查 orders(store_id, client_request_id)：若并发插入冲突由唯一索引兜底 → 回读既有订单返回
   f. 写入 orders（source='CUSTOMER_QR', created_by=null, guest_id=guestId, table_no=会话桌号, table_session_id, total_amount）
      + order_items 快照（沿用 order.service 内部实现，抽 shared core）
   g. 门店出单时机为 ON_ORDER → 同事务建 KITCHEN 打印任务（operator_id=null, operator_name='顾客自助'）；ON_PAY → 不建
   h. 清空 session_cart_items、session_carts.version+1
   i. 写 order 审计（source/guest 信息已在订单；如需要可写独立 consumer 事件表，P0 不写员工操作日志）
4. 提交后：pushPendingToStore(storeId)（若建了打印任务）→ 广播 consumer:order:created / consumer:cart:updated / consumer:session:updated
5. 返回订单（含有效量额、当单售后为空）
```

- 与员工结算/清台并发：会话行 `FOR UPDATE` 保证先提交成功则后结算可见新订单；若结算先完成（`SETTLED`），提交返回 409 `SESSION_NOT_OPEN`，顾客端刷新显示待清台（不会出现「已结账还能下单」）。
- 与商品变价/沽清并发：事务内按当前 `store_goods/sku/options` 重新校验与算价；提交前菜单显示旧价时以服务端返回的新金额为准，响应中返回明细，客户端提示「部分菜品价格已更新」。
- 订单行快照与员工单完全一致；`line_no` 从 1 递增；金额用共享 `money()` 工具（四舍五入 2 位，与现有 `order.service` 一致）。

**B. 购物车命令**

- 单事务：`INSERT ... ON CONFLICT DO NOTHING session_cart_ops(op_id)`，影响行数 0 → 说明重复 `opId`，直接返回当前购物车（幂等）；否则锁 `session_carts`（不存在则创建），校验会话 `OPEN` 且接单中，校验商品/SKU/选项合法性（不校验沽清？——允许加入购物车但标记 `unavailable`；提交时强制拦截。也可加购即拒沽清商品，推荐加购允许+预览标记，提交强拦截，避免同桌同时加最后一份时体验突兀），改 `session_cart_items`，`version+1`，返回重算后的 `ConsumerCart`；提交后广播 `consumer:cart:updated`。
- 行合并键：`store_goods_id + sku_id + option_ids 排序后 + remark`；同键 `quantity` 累加（≤999）。

### 8.6 共享契约与错误码（`packages/shared` 扩展）

- 新增 schema：`consumerResolveSchema`、`consumerSessionSchema`、`consumerMenuSchema`、`consumerCartSchema`、`consumerCartItemSchema`、`consumerOrderSchema`、`consumerServiceRequestSchema`、`payIntentSchema`（P1）等，同时后端 controller 入参用同一份 schema。
- 新增常量：`ORDER_SOURCES = ["STAFF","CUSTOMER_QR","CUSTOMER_MINI"]` 与标签（「员工点单 / 顾客扫码 / 顾客小程序」）；`CONSUMER_ERROR_CODES` 或扩展 `ERROR_CODES`：
  - `CONSUMER_ORDERING_DISABLED`、`CONSUMER_ORDERING_PAUSED`、`SELF_OPEN_DISABLED`、`TABLE_PENDING_CLEAN`（复用现有语义）、`SESSION_NOT_OPEN`、`SESSION_ENDED`、`CART_EMPTY`、`CART_CHANGED`、`CART_ITEM_UNAVAILABLE`、`GUEST_TOKEN_EXPIRED`、`ORDER_ALREADY_PAID`、`PAY_INTENT_EXPIRED` 等（具体数字编码按仓库现有 `ERROR_CODES` 段位分配，避免撞号）。
- 新增 Socket 事件（建议命名空间前缀 `consumer:`，写入 `shared/constants/socket.ts`）：
  - 服务端 → 顾客：`consumer:cart:updated`（`{version, cart}`）、`consumer:session:updated`（`{sessionId, status, totals}`）、`consumer:order:updated`（`{orderId, orderNo, status}`）、`consumer:menu:changed`（`{storeId, menuVersion}`）、`consumer:service:updated`（P1）；
  - 服务端 → 门店员工端（`store:{storeId}` Room）：`consumer:order:created`（`{storeId, sessionId, tableId, tableName, orderId, orderNo, itemCount, totalAmount, source}`）、`consumer:service:requested`（P1）；
  - 房间名：`session:{sessionId}`、`consumer-store:{storeId}`（顾客只读）；现有 `store:{storeId}` 员工 Room 不变。
- 现有 `Socket.IO` 网关改动：握手按 token 类型分流（员工/游客）；发送侧按事件推送到对应房间；`consumer:menu:changed` 可在员工端改价/沽清/上下架后由 store 模块发（通过 socket 网关 `pushMenuChanged(storeId)`）；desktop 接入 `consumer:order:created` 做提示与 query 失效。

### 8.7 后端改造点清单（不改的地方也要明确）

| 位置 | 改动 |
| --- | --- |
| `order/order.service.ts` | 从 `createOrder` 抽出事务核心 `createOrderTx(tx, { actor, source, ... })`，员工入口与顾客购物车入口共用（定价/规格/选项/沽清/称重/出单时机不动）；`createdBy` 可空，打印任务 `operatorId/operatorName` 支持无员工（`顾客自助`）；`payOrder` 抽出 `completeOrderPaymentTx` 供在线支付回调复用 |
| `order/order.schema.ts` / `order.mapper.ts` / `shared/schemas/order.ts` | `createdBy` 可空 + `source` 输出；打印/小票/桌面展示兼容 |
| `session/table-qr.service.ts` | 抽取 `verifyAndResolveQrOpen(...)` 内部函数（验签/桌台启用/已有 OPEN/SETTLED/自助开台条件/source=QR/并发唯一键兜底）供员工扫码与 `consumer` resolve 共用；`issueTableQr` 返回 `scanUrl`（`CONSUMER_APP_BASE_URL + scanPath`） |
| `session/table-session.service.ts` | 无需改状态机；结账/清台/reopen/合并后通过 socket 推送 `consumer:session:updated`；换台/并台后顾客令牌仍按会话有效 |
| `store/store.service.ts` | 新增门店顾客配置读写（`getStoreConsumerSettings`/`updateStoreConsumerSettings`，字段级权限：`pos:cashier:write` 或 `store:config:write`；`online_pay_enabled` 建议仅超管/总部支付配置打开，或由超管配置在 store 表） |
| `store` 商品变更处（改价/上下架/沽清） | 调 `pushMenuChanged(storeId)` 通知顾客端菜单失效（可节流 1s） |
| `infra/socket/socket.gateway.ts` | 支持 guest token 握手、Session Room、员工 Room 事件与连接数限制；打印桥逻辑不动 |
| `app.ts` / `env.ts` | 挂载 consumer/payment 路由；`CONSUMER_APP_BASE_URL`、`GUEST_JWT_SECRET`、支付相关 env；CORS 视部署同源策略补充（建议 H5 与 API 同域反代，避免宽 CORS） |
| 已有员工接口 | 除 `GET /table-sessions/qr` 返回 `scanUrl` 与订单 `createdBy` 可空外，**不修改鉴权与数据范围**；顾客流程不调用员工接口 |

---

## 9. 在线支付设计（二期，P1）

> P0 先上线「扫码点单 + 收银台/服务员结账」，不碰资金；在线支付作为 P1 独立工作流实现并默认关闭（`online_pay_enabled=false`）。理由：支付涉及商户号/公众号/域名备案/证书/回调/退款/对账，需与门店财务流程一起验收；先让顾客点得起来、门店接得住，再接在线收款。

### 9.1 支付渠道矩阵

| 运行环境 | 可用渠道 | 官方口径要点 |
| --- | --- | --- |
| 微信内置浏览器（H5） | 微信 **JSAPI 支付** | 需在微信内打开商户 H5 页面，用公众号 AppID + 用户 openid 调起 `WeixinJSBridge`（`getBrandWCPayRequest`）；需公众号网页授权获取 openid |
| 微信外手机浏览器 | 微信 **H5 支付**（或支付宝 WAP） | H5 支付用于微信客户端之外的移动端网页（需在商户平台配置支付域名）；支付后返回 `redirect_url` 并调查单确认 |
| 微信小程序（未来壳） | 小程序支付 | 小程序内只能使用小程序支付（`wx.requestPayment`），openid 来自小程序登录 |
| 任意 H5（可选备选） | 支付宝手机网站支付（WAP） | 品牌需具备支付宝商户账号；P1 可先接微信支付，支付宝作为按需启用 channel |

- H5 端对渠道的探测：`navigator.userAgent` 判断微信内置浏览器；不满足条件的渠道不展示；支付能力均由 `payment` 模块配置决定（总开关 + 渠道开关），未配置时页面只显示「到收银台付款」。

### 9.2 数据模型（P1 拟）

```sql
CREATE TABLE payment_transactions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL REFERENCES stores(id),
  order_id         uuid NOT NULL REFERENCES orders(id),
  out_trade_no     varchar(64) NOT NULL UNIQUE,          -- 商户支付单号（一次支付意图一个）
  channel          varchar(16) NOT NULL,                 -- WECHAT_JSAPI | WECHAT_H5 | ALIPAY_WAP | WECHAT_MINI
  amount           numeric(10,2) NOT NULL CHECK (amount > 0),
  status           varchar(16) NOT NULL DEFAULT 'CREATED', -- CREATED | PENDING | SUCCESS | FAILED | CLOSED
  channel_trade_no varchar(64),                          -- 渠道交易号（对账/退款凭据）
  payer_openid     varchar(64),                          -- 最小化存储，仅用于退款/对账
  expires_at       timestamptz NOT NULL,
  paid_at          timestamptz,
  raw_summary      jsonb,                                -- 脱敏后的渠道关键字段（避免存完整敏感报文）
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_pay_status CHECK (status IN ('CREATED','PENDING','SUCCESS','FAILED','CLOSED'))
);
CREATE UNIQUE INDEX uq_pay_success_per_order ON payment_transactions(order_id) WHERE status = 'SUCCESS';
CREATE UNIQUE INDEX uq_pay_channel_trade ON payment_transactions(channel, channel_trade_no) WHERE channel_trade_no IS NOT NULL;

CREATE TABLE payment_notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel        varchar(16) NOT NULL,
  notify_key     varchar(128) NOT NULL UNIQUE,            -- 渠道通知唯一键（或 out_trade_no + 状态摘要）防重复
  out_trade_no   varchar(64) NOT NULL,
  channel_trade_no varchar(64),
  amount         numeric(10,2),
  raw            jsonb,
  processed_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payment_refunds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id      uuid NOT NULL REFERENCES payment_transactions(id),
  order_id            uuid NOT NULL REFERENCES orders(id),
  adjustment_id       uuid REFERENCES order_adjustments(id), -- 门店售后记录关联
  out_refund_no       varchar(64) NOT NULL UNIQUE,
  amount              numeric(10,2) NOT NULL CHECK (amount > 0),
  reason              varchar(200),
  status              varchar(16) NOT NULL DEFAULT 'PENDING', -- PENDING | PROCESSING | SUCCESS | FAILED | CLOSED
  channel_refund_no   varchar(64),
  requested_by        uuid REFERENCES employees(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
```

### 9.3 支付流程（下单与拉起）

1. 门店 `online_pay_enabled=true` 且 `payment` 模块已配置渠道；顾客在订单卡片点「去支付」。
2. 前端 `POST /consumer/orders/:orderId/pay-intents`（带 `opId`，防止双击生成多笔）：
   - 校验游客令牌属于该订单会话、订单属于本店、状态 `CREATED`、未超时；若已有 `SUCCESS` 返回 409；若存在未过期的 `CREATED/PENDING` 同渠道支付单，**复用原 `out_trade_no` 与原支付参数**（官方避坑：重复请求复用原商户订单号与有效期内参数，超过有效期整单关闭后重建）；
   - 生成 `out_trade_no`（如 `PAY + yyyymmdd + 序列/随机`，全局唯一），金额=订单 `total_amount`（精确到分，禁止客户端传金额）；
   - 微信 JSAPI：需先有 openid（H5 在微信内首次点支付时走公众号网页授权 `snsapi_base` 拿 code → 服务端换 openid，或提前静默授权）；调用统一下单获取 `prepay_id`，返回 `timeStamp/nonceStr/package/signType/paySign`；
   - 微信 H5：调用统一下单返回 `h5_url`（带 `redirect_url` 回到支付结果页）；支付宝 WAP 返回跳转表单/URL；
   - 下单前设置 `time_expire`（如 15 分钟）并与本地 `expires_at` 一致。
3. 前端调起支付；**客户端返回仅代表收银台流程结束**，不代表支付成功（官方安全规则：是否成功以服务端查单 `trade_state=SUCCESS` 或回调为准）。
4. 前端回到页面后调用 `POST /consumer/pay-intents/:id/sync` 主动查单 + 轮询 `GET /consumer/session`（2s 间隔、退避到 5s/10s，上限约 90s），展示「支付处理中」直到服务端确认成功/失败/关闭。

### 9.4 回调、查单与幂等

- **回调验签**：`/api/v1/payments/callback/wechat` 需访问原始请求体（`express.json` 的 `verify` 钩子保存 `rawBody` 或回调路由前用 raw body parser），校验平台签名/平台证书、`mchid/appid`、金额与 `out_trade_no`；支付宝校验签名与 app_id。校验失败返回渠道失败报文并记录告警。
- **幂等处理**（对齐官方「回调重试/查单补偿/T+1 对账」）：事务内
  1. `INSERT ... ON CONFLICT DO NOTHING payment_notifications`，重复通知直接返回成功；
  2. `SELECT ... FOR UPDATE payment_transactions WHERE out_trade_no=?`；状态已 `SUCCESS` → 仅补记 `channel_trade_no`（若空）并返回成功；状态 `CLOSED/FAILED` 但渠道显示成功 → 告警转人工（不擅自改单或退款）；
  3. 校验金额一致；不一致 → 告警、置异常、不发货/不改单；
  4. 更新 `payment_transactions` 为 `SUCCESS`（带 `WHERE status IN ('CREATED','PENDING')` 条件更新）；同订单其它未完成支付意图置 `CLOSED`；
  5. 调用订单域 `completeOrderPaymentTx`（与员工收款同一事务核心）：订单 `CREATED→PAID`（`payment_method` 按渠道映射 WECHAT/ALIPAY、`paid_by=null`、`paid_by_name='顾客自助'`、`received_amount=total`、`change_amount=0`）、按订单行扣库存（savepoint 兜底，失败不影响收款）、按门店出单时机补建后厨单/不重复、建结账单、推送 KDS/desktop/顾客端事件；**全部在一个数据库事务内完成**；
  6. 提交后推送打印/KDS/consumer socket；
  7. 返回渠道成功报文（HTTP 200 + 渠道约定 body）。
- **主动查单与关单**：BullMQ 定时任务每 30 秒扫最近 10–15 分钟内 `CREATED/PENDING` 支付单，调用渠道查单接口确认；查到成功按上述同一处理函数补入账（幂等）；超过 `expires_at` 仍未成功 → 调渠道关单并置 `CLOSED`；单号最多查 N 次后停止查单（对齐官方建议的轮询退避思路）。前端 `sync` 只是用户触发的加速，不作为唯一补偿。
- **T+1 对账**：定时任务下载渠道对账单，按 `out_trade_no` 与 `payment_transactions` 逐笔核对：渠道成功本系统非成功 → 告警并走补单（由店长/财务确认）；本系统成功渠道无记录 → 告警核查；金额不一致 → 差异单；对账结果写入既有财务报表/对账差异视图（P1 可先以独立 `payment_reconciliations` 表/页面呈现，字段对齐业务场景 §9）。

### 9.5 退款

- 员工在 desktop 发起售后退菜/整单退款（现有 `POST /order-adjustments` 或后续专门退款入口）时：
  - 若该订单的收款为在线渠道（`payment_transactions` 存在 `SUCCESS` 记录）：售后记录创建后生成 `payment_refunds`（`out_refund_no` 唯一、金额=该次售后金额、关联 `adjustment_id`），调用渠道退款接口（原路退回，金额不得超过原支付单可退余额；累计退款 ≤ 原实收，沿用现有售后累计上限校验）；退款成功回调/查询确认后更新 `SUCCESS`；失败保持 `FAILED` 并在售后记录/桌台收款页显示「渠道退款失败，请重试」，不打印退款小票直到成功（或按门店选择：受理即打印受理单、成功再打退款单，实施时定）。
  - 若为现金/线下收款：维持现有「登记退款 + 打印退款单 + 现场退还」流程，不调渠道。
- 部分退菜（`RETURN_ITEM`）、整单退款（`REFUND`）、折扣（`DISCOUNT`）均按售后金额原路退；渠道退款通常 T+1 到账，顾客端显示「退款处理中 / 已退回」，不承诺实时到账。
- 线上支付订单的**未支付前**订单可由员工在 desktop 取消（现有 `cancel`/划菜流程）；顾客端不能自行取消已提交订单（P1 可提交「退菜申请」由员工处理）。

### 9.6 财务与报表口径

- 支付渠道流水号/商户单号入库，收款方式沿用 `WECHAT/ALIPAY`；`paid_by_name='顾客自助'`、订单 `source` 区分来源；对账、日结、交班现金不受影响（线上收款不进现金班次盘点，但进营业总额；交班页/资金日报已有渠道分类口径）。
- P1 需在 web-management 报表/对账页增加「线上支付」渠道汇总与差异提示（字段/页面随后续财务设计细化）。

---

## 10. 与既有端的协同与改动清单

### 10.1 desktop（门店收银台）

| 改动 | 说明 |
| --- | --- |
| 顾客新单即时感知 | 接入 `consumer:order:created`：顶栏通知/轻提示「A01 顾客自助下单 2 道 · ¥86.00」+ 刷新桌图/会话/订单相关 query；保留 15–30s 轮询兜底 |
| 订单来源展示 | 订单列表/收款页/会话订单展示「顾客自助」标签（`order.source !== 'STAFF'`）；`createdByName` 兜底「顾客自助」；小票/后厨单的桌号+轮次+「扫码」标识（后厨单不含金额的规则不变） |
| 收银流程 | 沿用现有收款/结账/退菜/售后退款/reopen；顾客单在会话内与员工单一致参与净额与结账；`ON_PAY` 门店顾客未付单由收银员收款触发后厨出单（现有 `payOrder` 已覆盖） |
| 顾客点单设置 | SettingsView 增「顾客扫码点单」卡片：显示总开关状态（可跳转/编辑）、**暂停接单**快捷开关、公告；权限同出单时机 |
| 服务请求（P1） | 顶栏铃铛/桌图角标提示呼叫服务员/催菜/退菜申请，点击定位到桌台会话 |
| 桌码 | 扫码开台沿用 `parseTableQrScanPath`（兼容绝对 URL），无需改扫码流程 |

### 10.2 web-management（管理后台 / KDS）

| 改动 | 说明 |
| --- | --- |
| 顾客点单设置 | 组织与门店或独立「顾客点单」页：逐店配置 `ordering_enabled / accepting_orders / allow_self_open / online_pay_enabled / announcement`；显示当前扫码 URL 与二维码下载（更新桌台管理页使用 `scanUrl`） |
| 订单/报表 | 订单列表与详情显示来源标签与「顾客自助」；报表可按来源筛选；财务对账接入线上支付流水（P1） |
| KDS | 保持现有实时事件；P1 配合「KDS 工单口径与出单时机解耦」（见 §10.3）；KDS 页面展示来源标签（可选） |
| 打印模板 | 后厨单/结账单模板增加可选来源标识与「顾客自助」署名；不改金额/菜品快照口径 |

### 10.3 依赖缺口：KDS 与订单项进度（P1）

1. **KDS 接单口径**：现状 `GET /kds/tickets` 默认 `PAID/PREPARING`，`ON_ORDER` 未收款单不出现在 KDS（虽然已打后厨单）。要让顾客端看到「后厨已接单/制作中」，必须让 KDS 能看到 `ON_ORDER` 的 `CREATED` 单（或引入以厨房打印任务/工单为源的 KDS 队列）。可选方案：
   - A（小改）：KDS 查询在门店 `kitchen_print_timing='ON_ORDER'` 时纳入「已建 KITCHEN 打印任务的 `CREATED` 订单」，KDS 接单（→`PREPARING`）即表示开始制作，不改状态机（`CREATED→PREPARING` 需允许或增加工单表）；需评估现有订单状态校验与报表口径影响；
   - B（推荐长期）：引入厨房工单（KOT）/订单项履约状态表，与付款解耦；打印与 KDS 都以工单为源，付款只管收款；改动面较大，适合与「逐菜进度」一起做。
2. **订单项级进度**（《业务场景与领域设计》§6.3）：需新增 `order_items.fulfillment_status`（`ORDERED → ACCEPTED → COOKING → READY → SERVED`）与时间戳，KDS/员工端操作推进；顾客端 `ConsumerSession.rounds[].items[].fulfillStatus` 只读展示，汇总「本桌 N 道：x 已上桌 · y 制作中 · z 已下单」；上桌只由服务员/员工端确认，顾客端只读；制作中 30 分钟超时高亮（前后端共用阈值常量）。**在未实现前，P0 顾客端只展示订单级状态，不做假逐菜进度。**

### 10.4 共享层的改动顺序建议

1. `packages/shared`：订单 `source`/`createdBy` 可空 + consumer DTO/常量/错误码/Socket 事件；
2. `apps/api`：迁移 0026 + consumer 模块（resolve/menu/cart/session/orders/read model）+ 订单核心抽取 + socket 游客分流 + 桌码 `scanUrl` + 配置读写；
3. `apps/web-consumer` + `packages/consumer-core`：P0 全流程；
4. desktop / web-management：来源展示、顾客新单事件、暂停接单/配置入口、二维码 absolute URL；
5. P1：KDS/逐菜进度、服务请求、payment 模块、online pay 开关与对账页面。

---

## 11. 安全、风控与合规

| 面 | 风险 | 设计对策 |
| --- | --- | --- |
| 桌码盗用/拍照远程下单 | 静态签名桌码被拍下后，店外人员可 resolve 开台或加入 | ① 仅 `ordering_enabled` 且 `accepting_orders` 的门店可下单；② `allow_self_open=false` 时只能加入员工已开的 OPEN 会话；③ 自动开台 30 分钟无落单自动 `ABANDONED`（已有）；④ 可选门店级「首单需服务员确认」后续加；⑤ 顾客端只能看本会话，不可枚举其他桌台；⑥ 发现异常店长可一键「暂停接单」；⑦ 对 resolve 按 IP/门店限流与监控 |
| 越权访问 | 改 `sessionId` 查看他人会话/订单/购物车 | 所有查询与写入以游客令牌 `sessionId` + `storeId` 为准；不接收客户端 `storeId`；会话不存在/不属于令牌 → 404/403，不区分细节；`sessionId` 为 UUID 随机，不可递增枚举 |
| 身份混用 | 员工 token 调顾客接口或反之 | 员工 JWT 与游客 JWT 使用不同密钥 + `typ` 校验；中间件互相拒绝；游客 token 不含员工 `userId/角色` |
| 价格/金额篡改 | 客户端改价、负数量、超量、称重伪造 | 金额/单价/小计/合计全部服务端按菜单+规格+选项重算；Zod 校验数量 1–999/重量上限；提交事务再次校验在售/沽清/停用；称重 P0 不开放顾客自助 |
| 并发/重复提交 | 双击下单、同桌同时提交、回调重复 | 提交 `opId` + `orders(store_id, client_request_id)` 唯一索引 + 会话行锁；支付 `out_trade_no` 唯一 + 回调通知表 + 条件更新 + SUCCESS 每单唯一 |
| 支付安全 | 前端伪造成功、金额不符、重复回调、证书校验 | 回调验签+金额/mchid 校验；客户端结果不可信，服务端主动查单；不跳过 TLS 证书校验；商户密钥/证书放环境变量或 KMS，不入库不入仓库；支付回调接口严格限流与告警；不存完整敏感报文 |
| 垃圾请求/刷接口 | 公开 resolve/menu 被刷、注册/登录无 | 公开接口按 IP/门店/设备限流（express-rate-limit 或 Redis 计数）；`resolve` 失败验签计数；Nginx/WAF 层按需加防重放；不提供短信/注册接口 |
| 数据泄露/隐私 | 暴露员工姓名、成本、内部备注、手机号 | 独立 `ConsumerSession` 读模型白名单输出；不返回员工/成本/审计字段；不收集手机号/微信昵称（支付所需 openid 最小化、仅用于支付/退款）；日志中脱敏令牌与 openid |
| 内容与合规 | 公开网页合规、微信内支付域名备案 | H5 域名、静态资源、API 同域 HTTPS；`CONSUMER_APP_BASE_URL` 为已备案域名；页面底部展示门店信息与品牌；隐私政策入口（P1 在线支付/会员时补充）；微信外 H5 支付需配置支付域名 |
| 会话与令牌 | 令牌泄露、长期有效 | 游客令牌 4h 过期；仅存 `localStorage`、不写 URL；会话结束服务端立即按状态拒绝；HTTPS 全程；游客连接 Socket 只读且限房间；必要时轮换 `GUEST_JWT_SECRET` |
| 依赖与部署 | 公开接口放大内网攻击面 | 建议 H5 与 API 同域反向代理（`order.example.com` → 静态 + `/api`），仅暴露必要路径；限流、超时、请求体大小限制（已有 1mb）；独立日志监控与告警 |

---

## 12. 分期交付与验收

### 12.1 分期

| 阶段 | 范围 | 交付物 | 关键验收 |
| --- | --- | --- | --- |
| **P0 扫码点单（先吃后付为主）** | 门店顾客配置与开关（默认关）＋桌码绝对 URL；`/api/v1/consumer` resolve/menu/cart/session/orders；游客令牌 & 限流；服务端共享购物车 + 实时同步；提交订单复用核心 + 来源/幂等；H5 扫码→人数→菜单→共享购物车→提交→订单页；desktop 新单提示/来源展示/暂停接单；web-management 配置入口；`consumer:order:created` 等事件 | 迁移 0026；`packages/consumer-core`；`apps/web-consumer`；API 集成测试；H5 Playwright E2E；desktop/web 适配 | 两位同桌同时加购/改单实时一致；并发提交只生成 1 单；`ON_ORDER` 落单即打印且 desktop/KDS（已收款后）可见；`ON_PAY` 未付不打印；暂停接单/售罄/待清台/清台各状态提示正确；跨店/跨会话越权全部拒绝；刷新/断网重试不重复下单 |
| **P1 在线支付 + 门店服务请求 + 进度** | payment 模块（微信 JSAPI/H5、支付宝 WAP 至少二选一跑通）、支付回调/查单/关单/对账、在线退款；订单与服务请求、呼叫服务员/催菜/退菜申请；KDS 口径与订单项履约状态、逐菜进度；web 财务对账基础展示 | 支付迁移与渠道适配器（含 mock 渠道供测试）；服务请求表与事件；KDS/desktop 处理界面；H5 支付页与订单进度 | 支付回调幂等/乱序/金额不符/掉 callback 查单补单；客户端伪造成功不生效；退款原路且累计不超实收；ON_ORDER 未付单 KDS 可见制作；逐菜状态与服务员上桌确认一致 |
| **P2 增强** | 门店列表/附近门店（定位）、会员/优惠/储值占位、AA/整桌合并线上付、评价/发票、小程序壳上线、P2 服务请求扩展（加菜申请自动 reopen 审批） | 对应模块与小程序 | 小程序复用 `consumer-core` 通过同一契约测试与验收清单 |

> 上线顺序建议：P0 先面向 `ON_ORDER`（先吃后付）门店开启；`ON_PAY` 门店在 P1 在线支付可用前保持 `ordering_enabled=false` 或明确提示「提交后到收银台付款」，避免顾客提交后不知道要付款、后厨不打印的困惑。

### 12.2 测试策略与验收清单

- **API 集成测试（真实 PG + 独立测试库，遵循仓库约定）**：resolve（有效/篡改签名/停用桌/门店关闭/待清台/已有 OPEN 加入/自助开台关闭/并发开台唯一键）；游客令牌越权（跨会话、跨店、员工令牌混用）；购物车（合并规则、opId 幂等、并发命令、沽清标记、清空）；提交（空车、售罄、变价、会话非 OPEN、并发提交唯一、幂等重放返回原单、ON_ORDER/ON_PAY 打印任务、订单 source/createdBy 空、desktop 事件载荷）；会话状态事件（settle/close/reopen/merge 后顾客接口表现）。
- **支付测试（P1）**：mock 渠道实现回调用例——重复回调、乱序（先回调后前端 sync）、金额不符、签名错误、回调丢失后查单补单、关单超时、退款部分/全额/累计超限/失败重试；每单最多一条 SUCCESS 唯一约束。
- **`consumer-core` 单测**：金额预览/合并键/状态与轮次映射/错误码文案/realtime reducer；Vue 壳组件测试关键弹层与校验。
- **E2E（移动视口 Playwright）**：两个浏览器上下文模拟同桌共享购物车 → 一方加菜另一方实时看到 → 一方提交订单 → 另一方收到「已提交」不重复 → desktop（Electron）收到新单提示与订单 → 收银台收款/结账 → 顾客端状态更新 → 员工 reopen → 顾客继续加菜；弱网重试（重复点击提交只出一单）；`ON_PAY` 门店提交后不打印、收款后打印。
- **手工/真机验收**：微信 iOS/Android 内置浏览器、系统相机扫码、锁屏后回到页面、切换网络、字体放大、底部安全区；一张二维码在 H5 与（未来）小程序双端进入同一会话。
- **性能/容量**：单店 50 桌、同桌 6 人同时操作购物车、峰值 100 次/分钟提交的压测；公开菜单接口缓存命中与 Socket 连接数观察。

---

## 13. 设计决策与待评审问题

### 13.1 本稿已定设计决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D1 | `web-consumer` 是独立应用 `apps/web-consumer`，不并入 web-management / desktop；另建 `packages/consumer-core` 作为与未来小程序共享的领域核心 | 公开/匿名/移动端与两个员工端的安全域、UI 密度、构建目标完全不同；逻辑共享而非壳合并 |
| D2 | H5 壳用 Vue3，未来小程序用 Taro React；不采用 uni-app，也不让 Taro 同时出 H5 | 遵循架构既定选型；Taro H5 运行时/WebComponent 性能不如原生 Vue DOM；团队 Vue 资产复用 |
| D3 | 顾客接口独立 `/api/v1/consumer/*` + 游客 JWT（`typ=guest`，绑定 `storeId + sessionId`），不复用员工接口 | 最小权限、可限流、避免泄露内部字段与越权；令牌不绑 `tableId` 以兼容换台/并台 |
| D4 | 共享购物车为服务端状态（`session_carts/items`），命令式接口 + `opId` 幂等 + 会话行锁；Socket 广播；客户端不整单覆盖 | 同桌并发写不丢变更、不重复加减；提交与服务端事实源一致 |
| D5 | 订单新增 `source`、可空 `created_by`、`guest_id`、`client_request_id`；下单/收款核心抽事务函数与员工端共用 | 一套定价/沽清/打印/库存规则，来源可审计可报表；不复制订单逻辑 |
| D6 | 门店级配置 `store_consumer_settings`，`ordering_enabled` 默认关闭；`accepting_orders` 支持一键暂停接单 | 多门店逐店灰度与营业现场可控；避免半成品菜单暴露 |
| D7 | 一张桌码 H5 URL 同时作为未来小程序入口（微信普通链接二维码打开小程序映射），API 层与壳无关 | 门店只贴一张码；两壳共用 resolve/会话 |
| D8 | 称重商品 P0 顾客端不开放自助下单（展示但引导找服务员）；在线支付 P1 且默认关闭 | 称重自助易争议/难校验；支付涉及资金合规先易后难 |
| D9 | 在线支付以渠道回调 + 主动查单为唯一成功依据；复用 `completeOrderPaymentTx`；退款原路、累计不超实收 | 对齐微信支付官方避坑与业务场景 §9（回调失败补单、T+1 对账、不改单重下） |
| D10 | P0 顾客端只展示订单级状态，不假装逐菜进度；逐菜进度与 KDS 工单口径解耦列为 P1 | 现状 KDS 只认 `PAID/PREPARING`，没有订单项履约状态表；先在文档明确缺口 |

### 13.2 待评审问题（需要产品/老板拍板）

1. **在线支付是否必须在 P0 上线？** 若门店多为先付后吃（`ON_PAY`），需要 P1 支付先于或同步 P0 上线，否则这些门店无法开放扫码点单（或只能走「提交后到收银台付款」）。
2. **微信支付商户资质与公众号/小程序 AppID 现状**：是否已有商户号、公众号（网页授权域名/JSAPI 支付目录）、小程序主体？H5 支付域名备案由谁办理？P1 进度取决于资质。
3. **是否允许顾客自助开台（`allow_self_open` 默认值）**：默认允许（D11 已定）还是默认关闭由服务员先开台？是否需要「首单需服务员确认」开关防恶作剧？
4. **称重菜是否后续开放顾客自助**：若海鲜/称重菜品占比高，是否需要「重量档位/服务员复核」方案。
5. **同桌共享购物车是否 P0 必须**：业务场景 §6.4 定为一期；若希望更快上线，可先做单人购物车（服务端仍按会话存，UI 不显示同桌动态）再补实时，但接口与表结构按本稿预留。
6. **顾客自助加菜与 `SETTLED` 重新开台**：待清台后顾客端是否允许自己点「申请加菜」（员工确认 reopen），还是 P0 仅由员工在 desktop 操作 reopen。
7. **KDS 未收款单口径**：选 A（小改 KDS 纳入 ON_ORDER 已出厨单的 CREATED 单）还是 B（引入 Kitchen Order/KOT + 订单项履约状态）；影响 P1 工作量与既有 KDS/报表测试。
8. **报表与交班口径**：线上支付渠道与 `source` 拆分在哪个报表/对账页面呈现、是否需要单独「线上营收」对账页（财务确认）。
9. **菜单图片与门店公开信息**：现有 `goods.imageUrl` 是否有可用图片 CDN/占位图规范；`stores.business_hours` 目前是自由文本，是否需要结构化营业时间（若要做「营业中/已打烊」自动状态则必须结构化，P0 先用人工开关/公告）。

---

## 14. 参考资料

### 14.1 仓库内文档与代码索引

- `docs/系统设计文档/02-业务场景与领域设计.md`：§1 业务定位、§3 各端职责、§4 顾客就餐全流程、§5 桌会话/订单/账单/收款、§6.3 订单项状态机、§6.4 同桌共享购物车、§7 库存、§9 支付与对账。
- `docs/系统设计文档/01-餐饮管理系统架构设计.md`：§2 技术选型（小程序 Taro React、Web Vue3、拒绝 uni-app 的理由）、§4 代码组织、§7.2 实时推送、§7.3 认证授权、§8 多端架构。
- `docs/系统设计文档/05-客户端工程规范.md`：§2 共享层、§3 通用约定、§4 小程序、§7 Web。
- `docs/系统设计文档/03-组织与权限设计.md`：§4 数据范围、§9 顾客与员工账号隔离。
- `docs/design/2026-12-19-收银端desktop设计.md`：D11 开台双入口与签名桌码/并发/幽灵会话；`docs/devlog/2026-12-20.md`：门店出单时机、退菜退款、reopen 的现状口径。
- 代码索引：`apps/api/src/modules/session/table-qr.service.ts`、`apps/api/src/modules/session/table-session.service.ts`、`apps/api/src/modules/order/order.service.ts`、`apps/api/src/modules/order/order.print.ts`、`apps/api/src/infra/socket/socket.gateway.ts`、`packages/shared/src/constants/table-session.ts`、`packages/shared/src/constants/socket.ts`、`apps/web-management/src/modules/store/views/TableManageView.vue`（现有桌码生成）、`apps/desktop-cashier/src/modules/session/components/ScanOpenDialog.vue`（现有扫码交互）。

### 14.2 外部资料（仅调研参考，非代码依赖）

1. yshop-drink 开源扫码点餐（多门店/SaaS，SpringBoot3 + Vue3 管理端 + uni-app 小程序；单人/多人协同桌码）：<https://segmentfault.com/a/1190000045461917>、<https://github.com/guchengwuyue/yshop-drink>
2. 三勾点餐系统（多门店/多租户，SpringBoot + uni-app 多端）：<https://gitee.com/victor123/food-java>
3. 暹罗点餐 siam-server（多门店连锁，uni-app 用户端可打包小程序/APP/H5）：<https://patch-diff.githubusercontent.com/siam1026/siam-server>
4. BiteGo 多人协同扫码点餐（桌台共享购物车 WebSocket + `cart.version` 乐观并发 + `opId` 幂等键、三层租户/门店权限、服务端校验客户端声明）：<https://bitego.net/>
5. OrderRestro 开源餐饮 POS（每桌二维码打开实时菜单、厨房显示、桌台状态）：<https://orderrestro.nodedr.com/>
6. 阿里云开发者社区《想做一套扫码点餐小程序系统？先了解这些核心功能》（扫码识别/菜单/购物车/下单/支付/桌台/后厨/多门店隔离）：<https://developer.aliyun.com/article/1779513>
7. 微信支付官方《支付模式》（JSAPI 适用于微信内打开 H5 调起；H5 支付用于微信外移动浏览器；小程序内只能小程序支付）：<https://pay.wechatpay.cn/doc/v2/merchant/4011939826>
8. 微信支付《支付回调和查单实现指引》（前端结果不可信需查单、定时轮询、T+1 对账）：<https://pay.weixin.qq.com/doc/v2/partner/4011984698>；H5 支付开发指引（返回后查单/回调/退款/对账）：<https://pay.wechatpay.cn/doc/v3/partner/4012074915>；H5 支付集成用例（前端成功不能当支付成功、整数计价、证书校验）：<https://pay.weixin.qq.com/doc/v3/merchant/4061594146>
9. 微信支付《接入易错点_小程序支付》（防重复点击、复用原商户订单号与有效期内支付参数、服务端幂等）：<https://pay.weixin.qq.com/doc/v3/merchant/4054257696>
10. 腾讯云开发者社区《微信支付回调的可靠处理：验签、幂等、对账与重试》（通知表唯一键 + 条件更新）：<https://cloud.tencent.com/developer/article/2803245>
11. 微信开放文档《扫普通链接二维码打开小程序》（H5 二维码规则映射到小程序页面、子路径匹配、域名备案与校验文件）：<https://developers.weixin.qq.com/miniprogram/introduction/qrcode.html>
12. Taro 官方《小程序性能优化指南》：<https://docs.taro.zone/docs/optimized/>；腾讯云开发者社区《携程 Taro 多端化探索与实践》（Taro H5 端 WebComponent 渲染大量重复节点耗时约为原生 div 的 7 倍）：<https://cloud.tencent.com/developer/article/2324657>

> 外部项目仅用于对照功能模型与踩坑点（多人协同购物车、桌码/多门店、支付幂等/对账），本系统的数据模型、接口与界面以本文档及仓库既有规范为准。
---

## 15. 实现落地补充（2026-12-20，P0 已落地）

本节记录实际交付时在评审稿基础上补充/收敛的口径，代码为准。

### 15.1 多门店风格与公开门店目录

- 门店新增 `store_consumer_settings.theme_preset`（迁移 `0030_store_consumer_theme.sql`，`VARCHAR(20)`，CHECK `CLASSIC | TEA | COFFEE | BISTRO`），默认 `CLASSIC`。
  - `CLASSIC` 经典暖红、`TEA` 茶韵墨绿、`COFFEE` 咖啡深绿、`BISTRO` 小馆炭橙；H5 通过 `html[data-theme]` 切换 4 套 CSS 变量（背景/卡片/主色/强调色/Hero 渐变）。
  - 该字段同时出现在 `GET /api/v1/consumer/stores`、`GET /api/v1/consumer/stores/:storeId`、`resolveQr`/`session` 的 `store` 对象中，H5 进入门店后自动应用该店主题。
- 新增公开门店目录（无需登录、复用二维码限流）：
  - `GET /api/v1/consumer/stores`：仅返回 `ACTIVE` 且 `ordering_enabled = true` 的门店（含 `id/name/address/businessHours/phone/announcement/themePreset` 等公开字段）。
  - `GET /api/v1/consumer/stores/:storeId`：单店公开信息（未开启/不存在按不可用处理）。
- H5 多门店入口：定位按钮（读取浏览器定位权限/状态，当前仅展示定位中/已定位/未授权/不可用；`stores` 暂无经纬度字段，不计算距离）、手动搜索选择门店、门店预览页、扫码自动按 `storeId` 命中门店；未配置 `CONSUMER_APP_BASE_URL` 时桌码回退相对 `scanUrl`。

### 15.2 实际代码结构

- `packages/consumer-core`（纯 TS，无 Vue/axios/Socket.IO 依赖）：`adapters.ts`（Http/Storage/Realtime）、`api.ts`（`CONSUMER_API_PREFIX = /api/v1/consumer`，H5 与未来小程序共用）、`domain.ts`（金额/状态/价格预览/可提交判断）、`errors.ts`（错误码文案映射）、`queries.ts`（Query key 与失效集合）、`realtime.ts`（事件映射与连接封装）。
- `apps/web-consumer`（Vue3 + Vite + Tailwind4 + Pinia + TanStack Query + Axios + socket.io-client，端口 `5175`）：
  - 路由 `/`（首页/多门店）、`/store/:storeId`（门店预览）、`/scan`（扫码解析与人数选择）、`/s/:sessionId/{menu,cart,orders,info}`。
  - 游客凭证按 `consumer_guest:<sessionId>` 存 localStorage；SessionLayout 统一加载会话/菜单/购物车并订阅实时事件，断线重连/页面可见时全量失效兜底。
  - 菜单：分类胶囊、菜品卡片、售罄/称重/暂停接单态、规格与口味 BottomSheet（必选校验）、底部共享购物车栏；购物车：共享提示、行项备注/数量/删除、整单备注、清空、幂等提交；订单：净额/已付待付/轮次卡片/售后与退款明细；信息：门店与本桌信息、重新扫码。
  - 视觉：移动端优先，桌面浏览器限宽 480px 居中；圆角卡片、玻璃吸顶、底部悬浮购物车、安全区适配、骨架屏与轻提示。
- 管理端：`StoreOrgView` 新增「扫码点单」列与配置弹窗（3 开关 + 主题 + 公告）；`TableManageView` 桌码复制使用绝对 `qr.scanUrl`。
- 桌面端：`PosLayout` 订阅 `CONSUMER_ORDER_CREATED`，本店顾客新单 toast + WebAudio 提示音并刷新桌台/仪表盘缓存；`SettingsView` 新增「顾客扫码点单」配置卡片；订单列表/收款页对非 `STAFF` 订单展示来源徽标。

### 15.3 验证记录

- `pnpm --filter @restaurant/api test`：合并主线后 31 文件 310 项通过（含 `test/consumer-ordering.test.ts` 15 项：开关/权限/验签/自助开台/共享购物车/幂等/加菜/收款后只读/暂停接单/公开目录与主题；从空库顺序执行 0001–0030 迁移）。
- `pnpm --filter @restaurant/desktop-cashier test`：12 文件 84 项通过（rebase 合入远端收银端 P2/P3 后）。
- `pnpm typecheck` 全仓通过；`web-consumer`、`web-management`、`desktop-cashier` 构建通过；`web-consumer lint` 通过。
- Chromium（390×844）H5 冒烟：首页门店目录与定位入口 → 门店预览（TEA 主题）→ 扫桌码选人数开台 → 菜单加购 → 第二位顾客扫同桌码加入并看到共享购物车 → B 加购后 A 页面经 WebSocket 实时同步到 2 件 ¥50.00 → A 提交订单 → 订单页刷新持久化（第 1 轮、订单号、待付金额）。
- 冒烟中修复：HTTP 适配器 baseURL 与 `consumer-core` 的 `/api/v1` 前缀重复导致 404；全局 `button { color: inherit }` 覆盖 Tailwind 文字色导致主题主按钮文字对比度不足；CartView/OrdersView 重复弹出「下单成功」。

### 15.4 仍属后续范围

- 在线支付（P1）、服务请求/逐菜进度、自定义品牌配色/Logo/封面、精确距离排序（需门店经纬度）、点单小程序壳（复用 `packages/consumer-core` 与同一套 API）。

---

## 16. 多门店差异化落地（2026-12-20，P1：主题包 + 业态模板 + 品牌素材）

在 P0 基础上按“共享业务核心 + 门店主题包 + 少量业态布局模板”的方案落地，不做按门店独立前端、不做任意 HTML/CSS/JS。

### 16.1 分层与职责边界

- **共享业务核心**（`packages/consumer-core` + consumer API）：扫码/开台/菜单/共享购物车/下单/轮次订单/实时通道/幂等与权限校验，所有门店与未来点单小程序共用。
- **主题与模板渲染**（`apps/web-consumer`）：CSS 变量主题包、模板注册表与布局组件随前端版本发布；不识别的新 `templateKey` 前端降级为 `QUICK_ORDER`。
- **总部治理**（`apps/web-management`）：在「组织与门店 → 扫码点单 → 配置」中统一编辑开关、主题、布局模板、自定义强调色、Logo/封面/主标题/公告，并提供 390×680 实时 iframe 预览（`/preview/:storeId` 支持 query 覆盖）。
- **门店收银端**（`apps/desktop-cashier`）：设置页只保留顾客扫码开放/接单/自助开台与主题快捷选择；布局模板、Logo、封面、主标题等品牌素材只读提示由总部配置，避免门店各自为政。

### 16.2 共享契约与数据

- `CONSUMER_THEME_PRESETS` 扩展为 6 套：`CLASSIC` 经典暖红、`TEA` 茶韵墨绿、`COFFEE` 咖啡深绿、`BISTRO` 小馆炭橙、`BBQ` 炭火焦糖、`HOTPOT` 沸腾红汤。
- `CONSUMER_TEMPLATE_KEYS`：`QUICK_ORDER` 快捷点单（横向分类胶囊 + 图文横卡，适合茶饮/咖啡/快餐）、`GROUP_DINING` 聚餐点单（左侧吸顶分类栏 + 右侧大图卡片 + 顶部聚餐提示条，适合火锅/烤肉/正餐）。
- 迁移 `0031_store_consumer_brand.sql`：`store_consumer_settings` 新增 `template_key`（默认 `QUICK_ORDER`，CHECK 约束）、`logo_url`/`cover_url`（VARCHAR 500，仅接受 http(s) URL）、`hero_title`（VARCHAR 40）、`accent_color`（`#RRGGBB`，CHECK 校验）；重建主题 CHECK 纳入 `BBQ/HOTPOT`。
- 公开门店目录/详情、`resolveQr` 与会话 `store` 对象统一输出 `templateKey/logoUrl/coverUrl/heroTitle/accentColor/announcement`。
- `accentColor` 服务端统一转大写保存与回显；配置变更写审计日志（before/after 全量字段）。

### 16.3 前端实现

- `web-consumer`：
  - `shared/theme.ts` 支持主题字符串或完整门店配置：有 `accentColor` 时内联覆盖 `--c-primary`、自动计算对比文字色 `--c-on-primary`、派生浅色 `--c-primary-weak`，并同步 `theme-color`；无自定义色时清理内联覆盖回落到主题预设。
  - 新增 `shared/templates.ts` 模板注册表；新增可复用 `MenuItemCard.vue`（`row` / `tile` 两种形态，统一售罄蒙层、规格提示、加购按钮）。
  - `MenuView.vue` 按模板切换布局；`SessionLayout`/`ScanView`/`HomeView`/`StorePreviewView` 统一应用完整主题配置并展示门店 Logo/主标题/公告。
  - 新增只读预览页 `/preview/:storeId`（`PreviewView.vue`）：不创建会话、不写数据，支持管理端通过 query 预览未保存配置，展示品牌头图、公告、模板布局与示例菜品。
- `web-management`：配置弹窗升级为左右两栏（左表单、右实时预览），表单支持 6 套主题、2 套模板、强调色开关/取色器/HEX 输入、Logo/封面 URL、主标题、公告；预览 URL 300ms 防抖，支持新窗口打开；保存 PATCH 全部字段（关闭自定义强调色传 `null`）。
- `desktop-cashier`：设置页主题下拉自动包含 6 套预设，显示当前布局模板只读文案，并说明品牌素材由总部统一配置。

### 16.4 验证记录（P1）

- `apps/api/test/consumer-ordering.test.ts`：16 项通过（扩展默认值、店长 PATCH 模板/品牌字段与强调色大写回显、公开目录/详情携带新字段、非法 accent/template/logo 返回 400）。
- Chromium（390×844）品牌冒烟：公开门店接口返回完整字段；`/preview` 应用 `HOTPOT` + `#123456` 强调色；门店页应用 `BBQ` + `#8a3b1f`、Logo、主标题、公告；扫码选 2 人进入 `GROUP_DINING` 菜单，强调色生效（修复：`SessionLayout` 监听完整 store 配置、`ScanView` 应用完整 store 对象），加购后出现「同桌共享购物车 · 1 件」。
- Chromium（1440×900）管理端冒烟：超管登录 → 组织与门店 → 打开配置弹窗 → 表单切换 `HOTPOT` + `QUICK_ORDER` → iframe 实时刷新为新主题/模板，控制台无错误；未保存取消不产生数据变更。
- 仍属后续边界：品牌图片仅支持 URL 输入（未做后台上传/图床托管）；模板目前为菜单页布局级差异（未做火锅锅底/烤肉部位等业态专属交互）；不做门店自定义 CSS/组件。
