# 移动 APP 端设计

> 定位：**每个员工人手一个的原生 RN 应用**，一个 APP 承载两种能力——员工模式与点单模式。状态（2026-12-25）：**员工模式已可用**（工程、5 格底栏、门店群聊 + 未读/图片/语音、门店现场作业与桌台上菜、顾客接待聊天与通知触达、排班/排休、考勤打卡 + 店长考勤管理、工资、公告、经营数据速览、门店页内嵌本店 KDS 只读看板）；**点单模式已落地**（堂食代客走 WebView 壳、打包外带走 App 原生极简快单，见 §2.2）。
> 端总览见《餐饮管理系统架构设计》8.1、8.3；门店群规则见《业务场景与领域设计》3.1。

## 1. 基本信息

| 项           | 内容                                                                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 定位         | 员工端（员工模式）+ 顾客端（点单模式），同处一应用                                                                                                                    |
| 端（应用）   | 移动 APP（原生 React Native）                                                                                                                                         |
| 使用者       | 每个员工；点单模式下顾客/店员也可用                                                                                                                                   |
| 技术栈       | React Native 0.88 + Expo SDK 58（托管工作流）+ TypeScript；expo-router + NativeWind v4 + React Native Reusables；EAS Build 分发                                       |
| 状态         | 员工模式已落地可用（群聊/现场作业/顾客接待/通知触达/排班/考勤/工资/公告/数据速览/内嵌 KDS）；点单模式已落地（堂食代客 WebView 壳 + 打包外带 App 原生快单） |
| 总览表对应行 | 员工端 · 移动 APP 的员工模式；顾客端 · 移动 APP 的点单模式                                                                                                            |

## 2. 定位与职责

一个 APP 内两种模式，由应用内切换、登录身份控制员工模式可见性：

### 2.1 员工模式（员工端）

- **员工管理**：个人信息、排班、签到、工资/公告。
- **移动作业**：代客点单、结账、店内移动作业；店内平板是同一 APP 的形态之一。
- **员工角色与门店归属**：员工分属不同角色（店长、经理、厨师长、副厨师长、员工；角色体系见《组织与权限设计》2 节），每人**归属一家门店**；总部职能线（财务、超级管理员/老板）不属于任何单一门店、数据范围为全部门店。
- **门店群（对讲机式全员频道，已实现）**：按组织归属派生——**一个门店就是一个全员群**，群 ID 即门店 ID，**无群表、无成员表、无建群/拉人/退群操作**，成员实时按 `employees.store_id` 派生（调店自动换群、离职自动出群）。
  - **交互取舍（2026-12-20 与产品确认；2026-12-21 总部视角补充）**：不发富媒体，只做"全员同时听见"的极简即时沟通——消息流 + 快捷短语 + 大发送键，类似对讲机；避免变成一个需要运营的 IM。M7 起已有未读角标（`store_chat_read_states` 一人一店一行）。
  - **入口（门店员工 / 店长）**：底部第 1 格「首页」，**登录后首页就是本店群聊界面**（打开即说话，不用先选会话）。
  - **总部职能域（2026-12-21 定调，已实现）**：不绑定单店，首页改为**群聊列表**（`GET /chat/groups` 返回数据范围内全部门店群：门店名 + 最新消息摘要 + 时间 + 未读数，按最近消息倒序，Tab 角标 = `totalUnread`）；点进 `/chat/[storeId]` 复用同一群聊页（`GET /chat/store?storeId=`），**总部可在可见门店群发言**（角色域 = HQ 即可，未来新增总部职能角色自动生效）。
  - 技术实现见 `docs/design/2026-12-20-移动APP门店群自动建群设计.md` §0（实施现状）与 §8（Socket 事件）。
- **原生能力**：定位签到、推送通知等由 RN 原生模块支撑。

#### 底部导航（5 格，仿抖音：常规 Tab + 中间凸起圆按钮）

| 位置 | Tab                | 承载                                                                                                                                                                       | 选它的理由                                                              |
| ---- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1    | 首页（群聊）       | 门店员工 / 店长：本店全员群聊（对讲机式频道：消息流 + 快捷短语 + 大发送键）；总部职能域：全部门店群列表（见下「总部视角」）                                                | 上班第一件事是"店里现在什么情况"，点击 App 即直达，是使用频率最高的入口 |
| 2    | 门店（现场 / 顾客 / 后厨） | 顶部三列：**现场**（本店桌态大盘、桌台详情逐道上菜）、**顾客**（本店顾客桌台接待）、**后厨**（本店 KDS 待上工单只读看板，与后厨大屏同一套数据/分组口径并实时同步）；**不显示营业金额**（金额只在桌台详情与收款流程里出现） | 对标前台收银台与后厨大屏的信息展示，服务员巡场、接待、看后厨进度一页可达 |
| 3    | 点单（凸起圆按钮） | 与顾客点单页一致的 WebView（`web-consumer` H5），只有一套点单 UI                                                                                                           | 高频动作放中间凸起位，一眼可见；不复制第二套点单界面                    |
| 4    | 考勤（顶部两列）   | 顶部分段「打卡｜工资」：打卡（定位围栏 + 签到/签退 + 本月记录）、工资（按月翻、应发/扣款分组、实发大字、只读）                                                             | 员工每天最高频的两个诉求放同一入口，进页面一滑即切                      |
| 5    | 我                 | 个人信息、工作台入口、我的排班/工资、修改密码、退出                                                                                                                        | 对标微信/京东的「我」                                                   |

**总部视角（总部职能域：超管 / 财务 / 未来总部职能角色；`shared` 的 `ROLE_DEFINITIONS.domain = HQ`）**：底栏由规格表 `src/core/navigation/tabs.ts` 数据驱动切换为 5 格普通排布（无凸起按钮），**不做点单、不做考勤**；工作台对总部隐藏点单 / 打卡 / 排班 / 工资 / 门店现场 / 考勤管理，保留公告与经营数据；直接访问 `/ordering`、`/attendance`、`/payroll`、`/schedule` 会被 `StoreStaffOnly` 守卫重定向回首页。

| 位置 | 总部 Tab     | 承载                                                                                                                                                               |
| ---- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | 首页（群聊） | 全部门店群列表（`/chat/groups`：最新消息摘要、时间、未读数、合计角标）→ 点进 `/chat/[storeId]` 群聊页（可发言）                                                    |
| 2    | 门店（列表） | 全部门店清单（`GET /store/stores`，按数据范围；点门店 → `/pos/tables?storeId=…` 进店**只读**巡检现场大盘，开台/收款等写操作仍由 POS 权限隐藏）                     |
| 3    | 数据         | **总部数据台**（`ReportScreen` 总部模式，按 `report:sales:read` 决定是否出现）：区间快捷（近 7/30 天、本月、上月）→ 分段「全部门店 / 按门店」→ 合计主卡（净额 + 环比上一同等区间）→ 退款折扣 → 走势 → 门店排行 Top5 / 按门店列表（可切排序：净销售额·订单数·客单价，含环比与占比）→ 点进单店看本店走势与商品榜；设计见 `docs/design/2026-12-21-总部数据Tab信息架构.md` |
| 4    | 公告         | 公告列表 + 有 `announcement:publish` 时显示「发布」（全部门店 / 指定门店多选，立即生效 + 有效时长）与「撤回」；详情展示署名（姓名 · 身份快照）、范围、时间、撤回人 |
| 5    | 我           | 现状（门店处显示「总部/未绑定门店」）                                                                                                                              |

> 首页（群聊）顶部还有一条**公告时效悬浮条**：只在有「当前生效」公告时出现，显示最新一条标题 + 未读红点 +（多条时）条数 + 剩余时效，点开是只读详情浮层；**公告由店长 + 总部职能域在 App 或 Web 管理后台发布**（`announcement:publish`，App 发布 = 立即生效 + 有效时长，精细定时起止在 Web 端），到期或撤回后服务端不再返回、悬浮条自动消失（见 §6）。
>
> 工作台（`/workbench`）的入口是数据不是布局：唯一事实源 `src/modules/workbench/entries.ts`（`WORKBENCH_ENTRIES`，按 `today / floor / me` 分组，每个入口带 `feature` 与 `visible(user)` 权限谓词）。加一个功能 = 加一行 + 在 `availability.ts` 登记 `FeatureKey`；页面本身不写角色判断。店长 / 经理 / 厨师长（`attendance:read` 看板 / 工时汇总 + `attendance:manage` 补卡 / 复核，副厨师长继承）在「今日」组看到「考勤管理」；2026-12-22 起考勤由门店管理——总部现有角色（超管 / 财务）不持考勤权限，管理端按职能负责，待未来总部人事职能落地再授 `attendance:read`（`web-management`「考勤查询」页只读，不补卡、不复核）。
>
> 视觉基调（2026-12-21 改版 v3）：清爽白灰底 `#F3F4F7` + 纯白卡片 + 品牌绿 `#089151` 点缀（参考 iOS / 微信 / 支付宝 / 京东，暗色为中性深灰）；白底悬浮胶囊底栏；各页顶部不放与底栏重复的页面名大标题。5 个 Tab 都是真实路由，无 Modal、无「＋」；「点单」是唯一的凸起圆形按钮（业务核心动作）。工作台（签到/排班/公告/店内作业聚合）降为二级页 `/workbench`，从「首页」右上宫格按钮与「我 → 工作台」进入。

### 2.2 点单模式（顾客端）

- 与 `web-consumer`、小程序同类：看菜单、加购、下单、叫号、看订单进度（见《系统架构设计》8.2）。
- 顾客、店员都可在应用内切换使用——"员工端 + 顾客点单端"是定位不同、同处一应用的两套能力。
- **代客点单（2026-12-21 已实现，堂食）**：顾客能自己点就自己扫码（小程序 / H5 自助）；
  **只有顾客让服务员代点时才用 App**。所以堂食入口是「选一张桌」而不是扫码——
  点单 Tab「堂食点单」→ 选桌浮层（用餐中直接点单 / 空闲桌选人数开台后点单 / 待清台提示先清台）
  → `POST /table-sessions/:id/entry-ticket` 取一次性 ticket（120 秒）→ WebView 打开 H5 `/entry?ticket=…`
  → H5 兑换顾客凭证后进同一套菜单/购物车/下单。订单 `source=STAFF`、`created_by=代客员工`，
  代客免门店「顾客扫码点单」总开关但仍受「暂停接单」限制。员工令牌永不进 WebView。
- **打包外带（2026-12-21 已实现，App 原生极简快单）**：外带没有桌会话，顾客通道的凭证/购物车/下单
  全绑在会话上（复用就要新开外带购物车表 + 无会话游客令牌 + H5 `/takeout`，改动面比堂食大）；
  而外带的真实场景是「服务员在手机上帮顾客快速开一张打包单」。因此改走
  点单 Tab「打包外带」→ 在售固定价菜品（含规格单选、选项单选/多选与必选校验，与后端
  `createOrderInTx` 同口径）→ `POST /orders`（`dineType=TAKEOUT`、不挂桌会话，后厨打印/日结口径不变）
  → 可立刻收款（复用 `PayOrderSheet`），未收款的在页头「待收款外带单」继续收
  （`GET /orders?status=CREATED` 过滤 `dineType=TAKEOUT`）。**零后端改动**。
  这是对「点单只有一套 UI」的明确例外（外带菜单页是 App 原生薄实现）；主动收窄：称重菜不做（去收银台）、
  无取餐号/叫号。
- **实现口径（2026-12-20 决策，针对顾客自助扫码与堂食代客）**：点单模式在 App 内是 **WebView 壳**——原生扫码（expo-camera）→ 同源校验 → 加载 `web-consumer` H5 的 `/scan?storeId=&tableId=&sig=`；点单界面只有一套（不复制第二套 UI）。游客令牌留在 WebView 内，与员工令牌物理隔离。详见 `docs/design/2026-12-20-移动APP工程结构与信息架构设计.md` §9。

## 3. 边界：明确不做什么

| 不做                                      | 归属                                     |
| ----------------------------------------- | ---------------------------------------- |
| 菜单、价格、库存、权限等后台配置          | `web-management`（员工模式只读消费配置） |
| 常开前台收银 / 打印代理                   | `desktop-cashier`                        |
| 后厨订单展示（只读；接单/出餐在前台终端） | KDS                                      |
| 重复实现点餐业务规则                      | 复用 `packages/shared`                   |

> 员工模式是"移动作业端"，不是"袖珍管理后台"——配置权仍归 `web-management`；总部财务/老板在 APP 上看的是数据范围允许的全部门店视图，不改配置。

## 4. 与其他端的职责关系

| 对端                    | 关系                                               | 数据 / 事件流向                                                              |
| ----------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------- |
| `web-consumer` / 小程序 | 点单模式与二者**同定位不同端**                     | 共享 `packages/shared` 业务层、Zod schema、`packages/api-client`；无端间直连 |
| `web-management`        | 员工 APP 消费配置、做移动作业；管理端做配置与解释  | 配置唯一写入端在管理端；员工模式只读消费                                     |
| `desktop-cashier`       | 同为店内作业面：APP 移动、desktop-cashier 固定前台 | APP 可代客点单/结账，纸质厨单与打印代理在 desktop-cashier                    |
| KDS                     | 员工（厨师长等）也用 APP；KDS 是后厨大屏展示       | 订单/工单经 `api`；后厨作业展示在 KDS                                        |
| 门店群                  | 同店员工自动入群、总部进所有群                     | 走按门店 Socket.IO Room（服务端按 `store_id` 派生）                          |

## 5. 共享与依赖（一朵云原则）

- **`apps/api` 是唯一事实源**：员工、订单、门店群等所有读写只走 `api`，与其他端不直连。
- `packages/shared`：点餐业务层、角色/权限口径、Zod schema 与顾客端共用；门店群规则复用 `resolveStoreScope()` 的 `crossStore` 判定。
- 点单界面经 WebView 直接复用 `web-consumer`（`packages/consumer-core` 由 web-consumer 消费，App 不直接依赖）。
- `packages/api-client`：类型化接口与统一响应/错误出口（当前仍为占位；各端消费 `packages/shared` 的契约类型）。
- Socket.IO：门店群消息走门店 Room；订单进度走桌会话 Room。
- 原生适配：定位、推送等 RN 原生模块只在 APP 壳内实现。

## 6. 落地状态与相关文档

### 6.1 里程碑与代码位置

| 里程碑 | 能力                                                         | App 侧代码                                                                                                                                                                                                                                                             | 后端 / 契约                                                                                                                                                                   | 状态                                           |
| ------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| M0     | 工程骨架、底栏 5 格、登录、我、改密                          | `src/app`、`src/modules/{auth,profile}`                                                                                                                                                                                                                                | 复用既有员工登录接口                                                                                                                                                          | 已完成                                         |
| M0     | 门店群（对讲机式）                                           | `src/modules/chat`                                                                                                                                                                                                                                                     | `apps/api/src/modules/chat`、迁移 `0034_store_chat_messages`                                                                                                                  | 已完成                                         |
| M1     | 门店现场写操作                                               | `src/modules/pos/screens/store-overview-screen.tsx` + 桌台详情浮层                                                                                                                                                                                                     | 复用既有 `table-sessions` / `orders` 员工接口                                                                                                                                 | 已完成                                         |
| M2     | 点单 Tab 壳 + 堂食代客点单（选桌 → 换票 → WebView）          | `src/modules/ordering`（`components/dine-in-sheet.tsx`、`lib/scan-payload.ts`）                                                                                                                                                                                        | 迁移 `0043_consumer_staff_entry.sql`、`POST /table-sessions/:id/entry-ticket`、`POST /consumer/entry/exchange`、H5 `/entry`                                                   | 已完成                                         |
| M3     | 排班与休息安排                                               | `src/modules/schedule`                                                                                                                                                                                                                                                 | `apps/api/src/modules/schedule`、迁移 `0035_schedule` + `0036_schedule_half_day_rest`                                                                                         | 已完成                                         |
| M4     | 考勤打卡（本人员工端）                                       | `src/modules/attendance`（考勤 Tab 打卡列：定位 + 签到/签退 + 月历）                                                                                                                                                                                                   | `apps/api/src/modules/attendance`、迁移 `0037_attendance`（PostGIS 100 米围栏，任意门店可打卡）                                                                               | 已完成                                         |
| M4 补  | 门店位置（地图选点，管理端）                                 | —（web-management「组织与门店」MapLibre 选点）                                                                                                                                                                                                                         | `stores.location`（PostGIS，WGS84）；坐标只读回显不手填                                                                                                                       | 已完成（`123baae`）                            |
| M4 补  | 考勤管理（补卡 / 复核 / 工时汇总）                           | `src/modules/attendance/screens/attendance-manage-screen.tsx` + `components/patch-sheet.tsx` + `lib/attendance-manage.ts`（工作台入口 `attendanceManage`，按 `attendance:manage` 显隐）                                                                                | `apps/api/src/modules/attendance/attendance-manage.service.ts`、迁移 `0040_attendance_manage.sql`；`/api/v1/attendance/manage/{board,summary,patch,review}`                   | 已完成（`94c1361` 后端 / `26f97ff` App）       |
| M5     | 工资本人                                                     | `src/modules/payroll`（`PayrollPanel` 一份 UI 两处入口）                                                                                                                                                                                                               | `apps/api/src/modules/payroll`、迁移 `0037_payroll_statement`、`packages/shared/src/{constants,schemas}/payroll.ts`                                                           | 已完成                                         |
| M6     | 公告（App 只读 → 2026-12-21 起店长/总部可在 App 发布与撤回） | `src/modules/announcement`（群聊顶部悬浮条 + 详情浮层 + 列表页 + `announcement-publish-screen.tsx` 发布页；列表按 `announcement:publish` 切 `/manage`，展示署名/范围/时间/撤回人）                                                                                     | `apps/api/src/modules/announcement`、迁移 `0038_announcement` + `0045_announcement_scope_signature`（`scope_type`、`announcement_stores`、`created_by_title`、`revoked_by*`） | 已完成                                         |
| M7     | 经营数据（速览）                                             | `src/modules/report`（净销售额 + 趋势自绘柱图 + 门店对比 + 商品排行；定位为速览，不再加分析维度，深入分析去 web 销售报表）                                                                                                                                             | 复用 `GET /reports/sales`                                                                                                                                                     | 已完成                                         |
| M7     | 门店群未读 + 前台提示                                        | `src/modules/chat`（`useChatUnread` 首页 Tab 角标；停留群聊即已读并合并上报；停在别的 Tab 有新消息轻触感提示）                                                                                                                                                         | `GET /api/v1/chat/unread`、`POST /api/v1/chat/read`、迁移 `0039_store_chat_read_state`（一人一店一行 `last_read_at`）                                                         | 已完成                                         |
| M7     | 通知触达 v1（站内通知 + Expo 远程推送）                     | `src/modules/notification`（`api.ts`、`lib/notification-view.ts`、`lib/push.ts`、`components/notification-bell.tsx`、`screens/notification-screen.tsx`）+ `app/(app)/notifications.tsx`；入口：总部群聊列表页头 / 门店群页头铃铛（未读角标） | 后端 `apps/api/src/modules/notification`（迁移 `0053_notifications.sql`：`notifications` + `device_tokens`）；`GET /notifications`、`GET /notifications/unread-count`、`POST /notifications/:id/read`、`POST /notifications/read-all`、`POST/DELETE /notifications/device-tokens`；触发点：排班改动 / 补卡 / 复核 / 立即生效公告；推送走 Expo Push（`EXPO_PUSH_ENABLED`，测试与未配置时安全跳过）；设计见 `docs/design/2026-12-22-移动端通知触达设计.md` | 已完成（v1；群聊消息推送留 v2） |
| M8     | 收尾与验收                                                   | 文档对齐已完成（本文 + `availability.ts` 全量核对）；真机验收 / EAS 预览包需真机与用户 Expo 账号                                                                                                                                                                       | —                                                                                                                                                                             | 进行中（待真机）                               |
| M9     | 总部视角（超管 / 财务 / 未来总部职能角色）                   | `src/core/navigation/tabs.ts`（底栏规格表）+ `store-staff-only.tsx`（门店页守卫）；`chat/screens/chat-groups-screen.tsx`、`store/screens/store-list-screen.tsx`、`report`、`announcement` 发布页；`app/(app)/chat/[storeId].tsx`、`app/(app)/announcement-publish.tsx` | 角色域 `ROLE_DEFINITIONS`（`shared/constants/roles.ts`）；`GET /chat/groups`、`GET /chat/store?storeId=`；公告 `ALL/STORES` 范围 + 署名快照 + 撤回留痕；迁移 `0045`           | 已完成（移动端；web 管理端同步改动见设计说明） |
| M9     | 我的档案（本人只读）                                         | `src/modules/profile/screens/my-profile-screen.tsx` + `lib/profile-view.ts`；入口「我 → 个人信息 → 我的档案」（`/my-profile`）；页头眼睛按钮切换敏感项（身份证号 / 工资卡号 / 月薪）打码 | 复用 `GET /api/v1/employees/me`（本人视角、零参数、不看他人），零后端改动 | 已完成 |

### 6.2 已落地的员工端接口（App 只读这些，不自造数据）

| 能力             | 接口                                                                                                                                                                                                                                                                                                                                 | 口径要点                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 排班             | `GET /api/v1/schedules/my`、`GET /api/v1/schedules/store`、`PUT /api/v1/schedules`                                                                                                                                                                                                                                                   | 一天一条：`FULL 上班` / `REST_AM 休上午` / `REST_PM 休下午` / `REST_FULL 休全天`；写权限 `schedule:manage`（店长、厨师长），员工只读本人                                                                                                                                                                                                                                                                                                     |
| 考勤（本人）     | `POST /api/v1/attendance/clock-in`、`POST /api/v1/attendance/clock-out`、`GET /api/v1/attendance/me/today`、`GET /api/v1/attendance/me/records?from&to`                                                                                                                                                                              | 任意门店 100 米内可打卡（借调/跨店支援；记录归属就近门店），迟到 = 上班卡晚于班次开始 + 5 分钟宽限，早退 = 下班卡早于班次结束 − 宽限，缺卡 = 有排班且班次已过仍无下班卡（读取时推导）；时间只认服务端                                                                                                                                                                                                                                        |
| 考勤管理         | `GET /api/v1/attendance/manage/board?storeId&from&to`、`GET /api/v1/attendance/manage/summary`、`POST /api/v1/attendance/manage/patch`、`POST /api/v1/attendance/manage/review`                                                                                                                                                      | 读（看板 / 工时汇总）只认 `attendance:read`、写（补卡 / 复核）只认 `attendance:manage`——两枚码都只授店长 / 经理 / 厨师长（副厨师长继承），读 / 写正交；总部现有角色（超管 / 财务）不持考勤权限（管理端按职能负责，待未来总部人事职能落地再授 `attendance:read`）；service 内数据范围收口（门店本店，跨店 403）；区间 ≤62 天；补卡 `{employeeId, workDate, clockInAt?, clockOutAt?, reason(1..100)}`，不能补未来 / 两张卡齐了不能补 / 整天没记录必须先补上班卡；复核 `{recordId}` 幂等，只对 shared `isAttendanceRecordAbnormal` 判定的异常记录有效；写操作日志 `ATTENDANCE_CHANGE` / `ATTENDANCE`                                     |
| 工资             | `GET /api/v1/payroll/me?month=YYYY-MM`                                                                                                                                                                                                                                                                                               | 不带 `month` = 最近有工资单的月，同时返回近 12 个可翻月份；**接口无员工参数**，只查当前登录者；`statement=null` 表示该月还没出（不是错误）                                                                                                                                                                                                                                                                                                   |
| 公告             | 员工端 `GET /api/v1/announcements/active`、`/`、`POST /:id/read`；发布端 `POST /`、`DELETE /:id`、`GET /manage`                                                                                                                                                                                                                      | 发布权限 `announcement:publish` 默认授予 **店长 + 总部职能域（`[...HQ_ROLE_CODES, STORE_MANAGER]`，未来新增总部角色自动生效）**，普通员工 403。范围 `scopeType`：`ALL` 全部门店（仅总部跨店范围可发）/ `STORES` 指定门店多选（每店须在发布者数据范围内）；署名 `createdByName` + `createdByTitle` 发布时快照；撤回记 `revokedBy/revokedByName/revokedAt`，已撤回在 `/manage` 可见；发布/撤回写操作日志（来源端 mobile-app / web-management） |
| 通知             | `GET /api/v1/notifications`（最近 50 条 + 未读数）、`GET /api/v1/notifications/unread-count`、`POST /api/v1/notifications/:id/read`、`POST /api/v1/notifications/read-all`、`POST/DELETE /api/v1/notifications/device-tokens`（登录即可，全部只操作本人数据） |
| 门店群           | `GET /api/v1/chat/store`（可选 `?storeId=` 查看指定门店群）、`GET /api/v1/chat/groups`、`GET/POST /api/v1/chat/messages`、`GET /api/v1/chat/unread`、`POST /api/v1/chat/read` + Socket `STORE_CHAT_MESSAGE`                                                                                                                          | 按门店自动派生群（无群表/成员表）；未读按「上次已读时间」现算（`store_chat_read_states` 一人一店一行，自己的消息不算未读，无已读基线不报未读）；`/chat/groups` 门店员工只返回本店 1 条，总部职能域返回数据范围内全部门店群（`lastMessage`/`unreadCount`/`canSend`/`totalUnread`），总部在任意可见门店群可发言                                                                                                                                |
| 经营数据         | `GET /api/v1/reports/sales?startDate&endDate`                                                                                                                                                                                                                                                                                        |
| 打包外带（快单） | `GET /store/stores/:storeId/goods?status=ON_SALE`（在售菜品）+ `GET /store/goods/:goodsId/skus`、`/option-groups`（选规格/口味，点开才取、按菜品缓存）；提交 `POST /orders`（`dineType=TAKEOUT`，不传 `tableSessionId`）；收款 `POST /orders/:id/pay`；待收款列表 `GET /orders?storeId&status=CREATED`（按 `dineType=TAKEOUT` 过滤） |
| 代客点单（堂食） | `POST /api/v1/table-sessions/:id/entry-ticket`（`pos:floor:write`，会话须 OPEN）→ H5 `/entry?ticket=…` 兑换 `POST /api/v1/consumer/entry/exchange`（公开）→ 之后全用顾客接口（菜单/购物车/下单）                                                                                                                                     |                                                                                                                                                                                                                                                                                                                                                                                                                                              | 按 `report:sales:read` + 组织子树范围过滤；App 只做速览（近 7 天 / 近 30 天 / 本月 / 上月），无权限渲染「没有查看权限」 |

### 6.3 设计与协作相关文档

- 工程结构与决策：`docs/design/2026-12-20-移动APP工程结构与信息架构设计.md`
- 门店群自动建群：`docs/design/2026-12-20-移动APP门店群自动建群设计.md`（§0 实施现状、§8 Socket 事件）
- 点单（堂食换票已实现；外带改走 App 原生快单，设计稿 §7 落地对照注明口径变更）：`docs/design/2026-12-21-顾客点单员工入口与H5外带模式设计.md`
- 剩余任务与进度：`docs/design/2026-12-21-移动APP剩余任务总体规划.md`
- 通知触达（站内通知 + Expo 推送）设计：`docs/design/2026-12-22-移动端通知触达设计.md`
- 店长功能与三端归属基线（稳定文档，新功能先查表）：`docs/design/2026-12-21-店长功能与三端归属基线.md`（desktop 管门店 / App 管员工 / web 要轻）
- 移动端总部视角与角色域：`docs/design/2026-12-21-移动端总部视角与角色域设计.md`（角色域唯一事实源、两套底栏、公告范围/署名/撤回契约、S1–S7 切片）；Web 管理端同步改动设计说明见 `docs/design/2026-12-21-公告与总部角色-Web管理端同步改动说明.md`
- desktop 店长工作台迁入与 web 收口（只设计不实现）：`docs/design/2026-12-21-desktop店长工作台迁入与web收口设计.md`
- 本地环境：`docs/开发环境搭建.md`；容器被重置后一条命令补库：`bash scripts/dev/setup-postgres.sh`

### 6.4 工程约定与已知坑（排查时先看这里）

- **依赖的前置能力**：员工角色与门店归属数据、门店群消息通道、点单模式接口（同顾客端）。
- **迁移编号可重号**：迁移器按**文件名**排序执行并记录文件名（`schema_migrations.name`），仓库里 `0033`/`0034`/`0035`/`0037` 都有两个不同名的文件，这是既有现状；**不要重命名已推送的迁移**（会让已执行过的库重复执行），新迁移从 `0039` 起。
- **集成测试跑在真实 PostgreSQL 上**：`apps/api/vitest.config.ts` 默认 `postgres://restaurant:restaurant@127.0.0.1:5432/restaurant_test`，`global-setup` 自动迁移 + seed RBAC，`fileParallelism: false`（共用同一个库，必须串行）。
- **`availability.ts` 是唯一的完成度事实源**：模块从「待接入」变「可用」时必须同步改它，否则页面会继续显示 PendingFeature。当前已无 `pending` 项：点单三项（`posOrdering` / `posDineInEntry` / `posTakeoutEntry`）均于 2026-12-21 转 `ready`；`myProfile` 已转 `ready`（本人档案走 `GET /employees/me`，2026-12-22）；新增 `notifications` 登记通知中心与远程推送（v1）。
- **工作台入口是数据**：`src/modules/workbench/entries.ts` 的 `WORKBENCH_ENTRIES` 是 App 首页导航唯一事实源（`key / title / icon / href / feature / group / visible(user)`）；新增入口 = 加一行 + 在 `availability.ts` 加 `FeatureKey`，页面本身不写角色判断。
- **底栏也是数据**：`src/core/navigation/tabs.ts` 的 `TAB_SPECS` 是底部 Tab 的唯一事实源（`route / title / icon / placement / visible(user)`，图标只存键名、布局层映射）；两种视角（门店员工 / 总部职能域）由 `visible` 谓词切换，布局只按 `visibleTabs(user)` 渲染并对不可见 Tab 设 `href: null`。总部判定只认角色域 `isHqRole`（`isHeadquarters`），公告发布判定 `canPublishAnnouncement` 优先用服务端 `permissions`；新增总部职能角色只改 `shared` 的 `ROLE_DEFINITIONS` + 重跑 seed。隐藏页面的路由文件用 `StoreStaffOnly` 兜底重定向（只做体验，安全边界仍在后端）。
- **日期与时区**：所有「日期」是门店时区（Asia/Shanghai，无夏令时）的本地日历日 `YYYY-MM-DD`，一律不走 `toISOString()` 推日期（会按 UTC 偏移串日）；补卡 `HH:mm` 用 `+08:00` 拼 ISO 提交，由服务端做权威校验。
- **纯函数必须可测**：区间快捷、时间换算、工时文案、权限/状态判定这类「算错了没人看得出来」的逻辑放模块 `lib/`，在 `apps/mobile-app/test/*.test.ts` 用 vitest（node 环境，不挂 RN/NativeWind）覆盖；组件与交互靠真机验收。
- **通知提示口径（App 自有分级，不改系统设置）**：声音只走系统通知通道、不绕过系统静音/专注，但提示音是 App 自带轻提示音 `gentle_chime.wav`（不用系统默认铃音）；Android 双渠道：`work`「排班与考勤」（DEFAULT + 轻提示音 + 短震 `[0,180]ms`，不 heads-up）与 `notice`「公告」（LOW + 无声 + 不震动，用户可在系统设置单独开关）；**防打扰**：北京时间 21:30–09:00 不发任何远程推送（站内照常落库），排休日（当天 `REST_FULL`）除排班变动外不发推送，公告静默送达（不响不震，前台也只出横幅）；群消息前台只给轻触感（不在群里时 3 秒节流）不出声；新公告生效轻触感一次（同一 id 每会话一次，5 秒内已有有声系统提示不叠加）。详见 `docs/design/2026-12-22-移动端通知触达设计.md` §5.1–§5.3。
- **视觉 token 只用语义色**（`bg-card`、`text-muted-foreground`、`bg-primary/8` 一类），不写死 hex；顶部不放大标题、不与底栏文案重复。
- **SDK 58（Expo Go 约定版本）与升级踩坑**：`expo ^58.1.4` / `react-native 0.88.2` / `react 19.3.0` / `expo-router ~58.1.1` / `react-native-webview 14.0.1` / `react-native-reanimated 4.7.1`；`app.config.ts` 的 plugins 里 `expo-status-bar` 是 SDK 58 要求的插件，别删。三处 58 专属坑：① expo-router 58 的 `BottomTabBarProps` 去掉了 `navigation`，改为 `emitter.emit({type:"tabPress",…})` + `navigateToTab(route.key)`，`insets` 也由导航器下发（见 `app/(app)/(tabs)/_layout.tsx`）；② `react-native-webview@14` 把类声明成 `WebView<P = undefined> extends Component<WebViewProps & P>`，默认泛型会让 props 塌成 `never`，JSX 里要写 `<WebView<Record<never, never>> …>`（见 `ordering-webview.tsx`）；③ 列表 `ListHeaderComponent` 空态返回 `undefined`，不能返回 `null`。
- **横屏 / 平板适配口径**：`app.config.ts` 的 `orientation` 是 `"default"`（竖横屏都允许）。断点判定与尺寸工具只有一份：`src/core/ui/responsive.ts`（`useResponsive()` 的 `isWide` = 横屏或宽 ≥600dp；`SHEET_MAX_WIDTH=560`；`gridTileWidth()` 算宫格数值宽；`sheetFrameStyle()` 出宽屏弹层卡片样式）。据此：底部 Tab 栏 `maxWidth 480` 居中；底部弹层宽屏收成 560 宽居中圆角卡片、贴安全区；工作台入口宫格与桌台宫格竖屏 2 列 → ≥600dp 3 列 → ≥900dp 4 列（`flex-wrap gap-2.5` + 数值宽，不用百分比）；扫码取景框边长 = 屏幕短边 × 0.52（限 140–260）。新增页面按这套写，**不要写死竖屏宽度或用 `w-[48.5%]` 这类百分比宽度**。
