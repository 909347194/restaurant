# Web 管理端设计（`web-management`）

## 1. 定位

`apps/web-management` 是总部与店长的管理后台，同时承载后厨大屏 `/kds` 与 App 内嵌看板免登录入口 `/kds/entry`。菜单由路由表过滤派生，页面准入与服务端权限矩阵同源。

## 2. 技术栈与结构

- Vue 3 + Vite + Vue Router（history）+ Pinia + TanStack Query + TanStack Table + Axios + Vee-Validate + Zod + Tailwind v4 + shadcn-vue（reka-ui / lucide-vue-next）。
- `src/modules/` 按业务域竖切（api/views/components/composables/stores），`src/api/` 统一封装 http 与内存会话，`src/router/routes.ts` 为菜单/权限单一事实源，`src/layouts/` 提供 `AdminLayout` 与全屏深色 `KdsLayout`。

## 3. 菜单与页面

| 分组 | 页面 | 主要能力 |
| --- | --- | --- |
| 工作台 | 经营概览 `dashboard` | 今日/近 30 天经营指标、快捷入口、待办中心（今日未锁定日结门店、待核对采购/盘点、打印结果未知/失败、近 7 日日结反结次数、近 7 日退菜/售后金额与笔数，按权限显示并 60s 轮询） |
| 个人中心 | 我的档案 `profile` | 当前登录人档案查看/改密入口 |
| 组织与人员 | 员工管理 `employees` | 仅超管：员工建档、档案编辑、角色/门店归属、账号级权限例外、停用/启用/注销、重置密码、资金 PIN |
| 组织与人员 | 考勤查询 `attendance/records` | 总部职能只读查看（`attendance:read ∧ HQ`）：看板/工时汇总；门店考勤在 App 管理 |
| 组织与人员 | 权限矩阵 `permissions` | RBAC 角色继承与权限配置查看/维护 |
| 组织与人员 | 组织与门店 `store/org` | 组织树/区域/门店维护、门店基础资料与营业配置、地图选点 |
| 门店运营 | 门店风格与品牌 `store/consumer-brand` | 顾客端主题/模板/品牌素材/公告/发布与版本回滚 |
| 门店运营 | 门店菜品 `store/menu` | 门店菜品经营信息、上架/下架、沽清、门店改价、做法/规格经营配置 |
| 门店运营 | 桌台管理 `store/tables` | 桌台区域/桌号/容量等档案维护与桌码展示 |
| 门店运营 | 订单管理 `orders` | 订单查询、详情、收款状态、退菜/售后记录、渠道流水号 |
| 门店运营 | 售后调整 `finance/adjustments` | 仅超管：售后/退款调整通道（资金复核） |
| 商品与库存 | 商品分类 `store/categories` | 品牌分类树维护 |
| 商品与库存 | 品牌商品库 `store/goods` | 品牌商品、规格 SKU、选项组、价格区间维护 |
| 商品与库存 | 库存台账 `stock/inventories` | 门店库存台账与流水查询 |
| 商品与库存 | 采购入库 `stock/purchases` | 门店采购单列表/详情、核对入库（审核通过入库并关联应付） |
| 商品与库存 | 盘点核对 `stock/inventory-counts` | 门店盘点单列表/详情、盘盈盘亏核对 |
| 打印管理 | 打印设备 `print/printers` | 云端打印设备编码/门店绑定/启用状态维护 |
| 打印管理 | 打印模板 `print/template` | 结账/后厨/退款/交班模板配置与预览 |
| 打印管理 | 分厨路由 `print/routing` | 菜品/分类到打印设备的路由规则 |
| 打印管理 | 打印任务 `print/tasks` | 任务查询、结果未知确认、失败补打 |
| 财务与薪资 | 日结单 `finance/settlements` | 日结查询、锁定/反结（超管/店长） |
| 财务与薪资 | 交班记录 `finance/shifts` | 交班单只读核对 |
| 财务与薪资 | 期间费用 `finance/expenses` | 按门店维护期间费用 |
| 财务与薪资 | 供应商 `finance/suppliers` | 供应商主数据维护/停用 |
| 财务与薪资 | 应付账款 `finance/payables` | 应付列表/详情、付款登记、汇总 |
| 财务与薪资 | 薪资核算 `finance/payroll` | 月度薪资核算（财务/超管） |
| 财务与薪资 | 发薪名册 `finance/payroll-roster` | 发薪名单与状态 |
| 公告与审计 | 公告管理 `announcements` | 发布全公司/指定门店公告、撤回、已读回执 |
| 公告与审计 | 操作日志 `finance/operation-logs` | 操作日志查询与切换门店留痕 |
| 数据分析 | 销售报表 `reports/sales` | 区间销售汇总、订单/商品/支付方式/渠道流水号；24 小时时段分布柱状图、高峰小时、午市/晚市/其他三段占比 |
| 数据分析 | 资金日报 `reports/funds-daily` | 按日资金汇总 |
| 数据分析 | 成本分析 `reports/cost` | 食材成本、人工、费用、毛利/净利 |
| 数据分析 | 经营总览 `reports/overview` | 月度店×指标总览与目标达成；门店日趋势（近 7/14/30 天，行=门店、列=日期，含合计与低于日均 50% 提示） |
| 全屏 | 后厨大屏 `/kds`、免登录入口 `/kds/entry` | 见 KDS 设计文档 |

页面可见性使用 `PAGE_VISIBILITY`，有服务端静态角色门槛的页面与 `PAGE_ACCESS` 对齐；数据范围由后端 `resolveStoreScope` 决定。权限不足时跳 `/403`，未登录跳 `/login?redirect=...`，未改密强制跳 `/change-password`。

## 4. 认证与请求

- access token 仅内存；refresh token 为 HttpOnly Cookie（`/api/v1/auth`），刷新页面静默调用 `/auth/refresh` 恢复会话并拉 `/auth/me`。
- Axios 统一拆响应信封、注入 Bearer；401 触发单飞续期并重试一次；业务错误经统一 `reportApiError` 提示。
- 列表/详情使用 TanStack Query 查询与失效；表格分页与筛选条件由各业务域封装。

## 5. 环境与命令

| 变量 | 说明 |
| --- | --- |
| `VITE_MAP_TILE_URL` | 组织与门店地图选点底图（WGS84/WebMercator，高德/腾讯 GCJ-02 底图会有偏移） |
| `VITE_CONSUMER_APP_URL` | 管理端展示顾客点单页/桌码的基地址，默认 `http://localhost:5175` |

命令：`pnpm --filter @restaurant/web-management dev`（5173，`/api` 与 `/socket.io` 代理至 3000）、`build`、`typecheck`、`test`、`lint`。

## 6. 当前边界

- 会员营销、储值、优惠券、电子发票、外卖平台对账等不在管理端范围。
- 总部当前没有考勤职能角色，现有总部角色看不到考勤查询页；未来新增获授 `attendance:read` 的总部角色时页面自动可见。
- 桌面端店长/厨师长工作台承担了部分本店现场操作（本店菜品、日结、打印、库存采购盘点），管理端同页面侧重总部核对与跨店管理，共用同一后端接口与数据。
