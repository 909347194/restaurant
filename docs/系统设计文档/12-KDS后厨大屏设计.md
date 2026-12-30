# KDS 后厨大屏设计

## 1. 定位与部署点

KDS 是后厨的**只读**订单展示看板，一套共享组件 `packages/kds`（`KdsBoard.vue` + `@restaurant/shared` KDS 纯函数）部署在三个位置：

| 部署点 | 入口 | 说明 |
| --- | --- | --- |
| 管理端 | `/kds`（管理端内） | 全屏深色 KDS 布局 |
| 收银台第二屏 | 桌面端 `/kds` | 复用当前登录会话打开，后厨无需另行登录 |
| 员工 App 内嵌 | App 门店页「后厨」列 WebView 打开管理端 `/kds/entry?ticket=...` | App 申请一次性换票（120 秒），Web 换出本店只读看板令牌（8 小时有效），不走管理端登录 |

- KDS 只消费订单与配置，不在大屏上执行接单/出餐/退菜/上菜；接单/出餐状态由前台终端推进，上菜确认由员工在桌面端或 App 完成。
- 数据范围：门店员工看本店；超管/财务按组织范围可见多店（部署点按门店展示）。

## 2. 展示模型

- **以桌/订单为单位**分组：堂食按桌会话聚合整桌订单的全部有效菜品，外带/无桌订单独立成卡。
- 纳入展示的订单状态：`ON_ORDER` 出单时机的门店包含 `CREATED`（落单即出后厨单）、`ON_PAY` 门店包含 `PAID` / `PREPARING`；等叫/暂缓（held）订单按共享逻辑单独处理，不计入待制作菜品。
- 每道菜展示菜名、规格/做法、数量、单菜备注（紧随菜品行内展示）；加菜以独立行追加并标注「加」，不合并成乘法数量。
- 整单备注展示在桌卡底部。
- 已上菜/已划退/已取消的菜品从待展示列表移除；全部上齐后整桌从队列移除。加菜或重新进入制作后重新出现。
- 等待时长从订单下单时间起算，显示在桌卡右上角（如「已等 X 分」，封顶 60+ 分），仅作为后厨节奏提示，不做催促文案；由员工确认整桌已上齐/完成时停止计时。可在配置中关闭显示。

## 3. 布局

- 横屏大屏采用**左宽主区 + 右侧窄队列**：
  - 主区展示当前聚焦桌/订单的整桌全量菜品、规格、备注、加菜标记、整单备注；
  - 右侧为待处理桌队列，轮换展示/可点击切换聚焦桌；
  - 顶部只保留当前北京时间，不放冗余标题栏或操作按钮。
- 内容超出可视区域时左右/主区自动缓慢滚动（常规内容约 24px/s、备注约 18px/s，悬停暂停，滚动到顶/底有停顿），不依赖人工触屏滚动。
- 值班/后厨无人操作场景下自动轮换；手动点击右侧桌卡可切换当前桌并重置轮换计时。

## 4. 轮换与门店级配置

配置存于门店（迁移 `0062_kds_config.sql`），全店所有大屏共用，字段：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `kdsAutoRotate` | `true` | 自动轮换；关闭后固定当前桌，由后厨点右侧队列切换 |
| `kdsRotateSeconds` | `5` | 每桌停留秒数，整数 2–30 秒，仅控制节奏，大屏不显示秒数/倒计时 |
| `kdsRotateOrder` | `FIFO` | 轮换顺序：`FIFO` 先到先做（下单最早优先）或 `TABLE` 按桌号升序（外带/无桌排最后） |
| `kdsShowWaitTime` | `true` | 是否在桌卡右上角显示等待时长 |

- 读取：`GET /api/v1/kds/config?storeId=`；写入：`PATCH /api/v1/store/stores/:id`（店长/经理/超管按门店配置权限）；收银台设置页提供 4 项配置面板、预设秒数（3/5/8/10）与恢复默认。
- 配置保存后通过 `kds:config:changed` 广播到同店所有大屏，大屏即时重取配置，无需刷新。
- 轮换算法（`planKdsRotation` / `nextRotationIndex`）在 `packages/shared` 中实现，考虑队列变化、当前桌被移除后的定位与安全停留上限；定时器在后台标签页被节流时通过安全停留兜底。

## 5. 实时数据

- 订阅事件：`kds:ticket:new`、`kds:ticket:changed`、`kds:config:changed`、`store:session:updated`、`store:takeout:updated` 等门店房间事件；进入页面时拉取当前门店 KDS 工单与配置。
- 收到工单新增/变更/桌会话/外带更新后失效工单查询并重算队列；配置变更直接替换本地配置。
- Socket 断线重连后全量刷新工单与配置，页面有数据加载/空态/错误态。

## 6. 共享领域函数

`packages/shared/src/logic/kds.ts`（`packages/kds/src/domain.ts` 兼容导出）提供：

- 展示判断：`isHeldOrder`、`isLiveItem`、`isPendingItem`、`groupTicketsByTable`、`orderGroups`；
- 等待时长与等级：`waitMinutes`、`formatWaitMinutes`、`waitLevel`、`KDS_WAIT_CAP_MINUTES`、`KDS_WAIT_WARN_MINUTES`、`KDS_WAIT_LATE_MINUTES`；
- 规格/数量/备注展示：`describeItemSpec`、`formatItemQuantity`；
- 轮换与定位：`nextRotationIndex`、`planKdsRotation`、`locateAfterRefresh`；
- 滚动参数：`KDS_SCROLL_DEFAULT_SPEED`、`KDS_REMARK_SCROLL_SPEED` 等；
- 事件映射：`eventMatchesStore`、`mapKdsEvent`。

管理端、桌面端与 App 内嵌使用同一套函数与组件，展示口径一致。

## 7. 权限与边界

- 所有登录角色持有 `kds:access`；KDS 端只读，无写接口。
- 不做叫号、催菜、按档口拆分、划单出餐操作；复杂厨房流转由现有订单/上菜确认与打印分厨路由承担。
- 配置为门店级，不在大屏上直接编辑；编辑入口在收银台设置页（门店管理线）与管理端门店配置。
