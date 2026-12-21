# desktop 店长工作台迁入 与 web「门店菜品」收口 —— 设计（交 desktop / web 开发线）

> 创建：2026-12-21 ｜ 状态：**已实现**（desktop / web 开发线已按 §5 六步落地，见 §8 落地对照；原设计稿保留供对照）｜ 依据：`docs/design/2026-12-21-店长功能与三端归属基线.md` §5 待办 #2–#5（desktop 有 3 条：#2 日结、#3 打印、#4 库存/采购/盘点；web 有 1 条：#5 门店菜品对店长只读）
> 不在本文：考勤管理页（归 App，App 线实现）；菜品经营（desktop 已有，不动）；桌台档案、打印设备配置、操作日志、报表（留 web，不动）

---

## 0. 一句话

把三组「门店的事」从 web 搬进 **desktop 店长工作台独立窗口**（日结锁定/反结、打印异常确认/补打、库存台账/采购入库/盘点），再把 web「门店菜品」对**门店管理层收口为只读**（写只在 desktop 店长工作台与总部菜品管理员）。**后端接口与权限码全部不变，只动 desktop / web 前端。**

## 1. 前置事实（2026-12-21 `master`）

### 1.1 desktop 店长工作台窗口现状

- 路由：`/manager-workbench`（`requiresAuth: false`，`apps/desktop-cashier/src/router/routes.ts`）→ `ManagerWorkbenchView.vue`，**目前只有一页：本店菜品经营**（`ManagerDishView.vue`）。
- 身份：主进程 `auth:bootstrap` 签发的短时店长凭证，进内存不落盘：`managerDevice { token, storeId, name, employeeNo, roles, permissions }`（`modules/store/api/manager.adapter.ts`）。**带 permissions，可直接按权限码决定页签/按钮显隐**；门店锁为 `managerDevice.storeId`。
- 不读收银台 Pinia 会话、不进 `PosLayout`：两个窗口共享身份会越店（现有注释已写明，沿用）。

### 1.2 既有接口（`/api/v1` 前缀，全部已存在，不改）

| 功能              | 接口                                               | 权限码                                      | 备注                                                                                          |
| ----------------- | -------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 日结列表          | `GET /settlements`                                 | `settlement:read`                           | 查询参数：`storeId` / `from` / `to` / `status`（`packages/shared/src/schemas/settlement.ts`） |
| 日结详情          | `GET /settlements/:id`                             | `settlement:read`                           |                                                                                               |
| 日结锁定          | `POST /settlements/lock`                           | `settlement:lock` 或 `pos:daily:write`      | 两码任一即可；默认都授给超管 + 店长                                                           |
| 日结反结          | `POST /settlements/:id/unlock`                     | 同上                                        | body 必填 `reason`（1..200 字）                                                               |
| 打印任务列表      | `GET /print/tasks`                                 | `print:manage`（整组路由级）                | 查询：`storeId` / `status` 等                                                                 |
| 打印任务详情      | `GET /print/tasks/:id`                             | `print:manage`                              |                                                                                               |
| 打印异常确认      | `POST /print/tasks/:id/resolve`                    | `print:manage`                              |                                                                                               |
| 打印补打          | `POST /print/tasks/:id/reprint`                    | `print:manage`                              |                                                                                               |
| 超时扫描          | `POST /print/tasks/scan-timeout`                   | `print:manage`                              | 可由页面「刷新」时顺带触发，或保留 web 定时                                                   |
| 库存台账          | `GET /stock/inventories`                           | 登录即可 + 数据范围                         |                                                                                               |
| 库存流水          | `GET /stock/inventory-movements`                   | 登录即可 + 数据范围                         |                                                                                               |
| 盘点单录入        | `POST /stock/inventory-counts`                     | `stock:adjust:write`（超管 + 门店管理层）   | 2026-12-21 改两段式：只提交盘点单快照，不改库存；核对确认在 web       |
| 采购单列表 / 详情 | `GET /stock/purchases`、`GET /stock/purchases/:id` | `stock:purchase:read`（超管 + 门店管理层 + 财务） |                                                                                               |
| 采购建单          | `POST /stock/purchases`                            | `stock:purchase:write`（超管 + 门店管理层） |                                                                                               |
| 采购审核          | `POST /stock/purchases/:id/approve`                | `stock:purchase:write`                      | 已收口到 web 管理端核对；桌面端令牌调此接口 403（来源端硬拦）         |

> 入参 / 返回体 / 校验：一律复用 `@restaurant/shared` 的 schema 与 `@restaurant/api-client` 的类型（与 web 现有页面同一份，不要在 desktop 另抄一份字段定义）。

### 1.3 web「门店菜品」写判定现状（收口对象）

`apps/web-management/src/modules/store/views/StoreMenuView.vue`：

- `canEditPrice = hasPermission(MENU_PRICE_WRITE)`（默认：超管、店长、厨师长、副厨师长）
- `canManageMenu = hasPermission(MENU_STORE_WRITE)`（默认：超管、店长、厨师长、副厨师长）
- `canChangeStatus = canManageMenu || hasPermission(POS_FLOOR_WRITE)`

→ **今天店长/厨师长/副厨师长在 web 上也能改价、上下架、沽清**，与 desktop 店长工作台是两个写入口。

## 2. desktop 店长工作台窗口：信息架构

```
┌ 店长工作台（独立窗口，managerDevice.storeId 锁本店）──────────────┐
│ [本店菜品]  [日结]  [打印]  [库存]        （页签按权限码显隐）      │
├───────────────────────────────────────────────────────────────┤
│  当前页签内容（单列卡片式，适配收银台屏幕；不出现门店选择器）           │
└───────────────────────────────────────────────────────────────┘
```

- 壳：沿用 `ManagerWorkbenchView.vue` 现有顶栏（标题 + 店长姓名/门店），下方加二级页签；页面用组件卸载即清状态（窗口关闭即丢会话）。
- 页签按权限显隐：`日结` 需 `settlement:read`（写按钮再判 `settlement:lock` 或 `pos:daily:write`）；`打印` 需 `print:manage`；`库存` 登录即有（读），写按钮判 `stock:purchase:write` / `stock:adjust:write`。**没权限的页签不显示**；直达也会被后端 403。
- 所有请求带 `storeId = managerDevice.storeId`（不信任任何用户输入的门店）；`manager.adapter.ts` 的 401 重试逻辑沿用（`bootstrap` 再一次）。
- 新页面与 `manager.adapter.ts` 的 HTTP 实例同源：新增 `modules/<domain>/api/*.api.ts` 工厂（入参 `HttpClient`），默认用收银台主会话 client、工作台窗口注入设备 client——与 `modules/store/api/dish.api.ts` / `store.api.ts` 同一范式。

## 3. 页面设计

### 3.1 日结（锁定 / 反结）

**目标**：打烊后店长在收银台电脑上一步完成「看当日汇总 → 锁定」。

- **列表**：默认本月（可切上月）；行 = 营业日、门店、状态（已锁定/未锁定/已反结… 取 `SETTLEMENT_STATUS` 枚举与中文标签）、净销售额；点行进详情。
- **详情**：营业汇总数字（沿用 `GET /settlements/:id` 现有 DTO，不重定义）；操作：
  - 未锁定 → 「锁定日结」按钮（判 `settlement:lock` 或 `pos:daily:write`）→ 二次确认 → `POST /settlements/lock`（带本店 `storeId` 与营业日，具体 body 以 shared schema 为准）；
  - 已锁定 → 「反结」按钮 → 弹窗必填原因（1..200 字）→ `POST /settlements/:id/unlock` `{ reason }`；
  - 成功后刷新列表与详情；冲突（已锁定重复锁 / 已反结）显示后端文案。
- **验收**：店长只看得到本店；财务/不可写身份看不到写按钮；反结原因必填且落到操作日志（后端已有）。

### 3.2 打印（任务 / 异常确认 / 补打）

**目标**：打印机卡纸/没出单时，人就在旁边——当场看任务、确认异常、补打。

- **列表**：状态筛选（待确认/失败/超时/已完成，取 `PRINT_TASK_STATUS` 枚举）；行 = 时间、类型、打印机、桌号/单号、状态；支持下拉刷新。
- **行操作**：`确认异常` → `POST /print/tasks/:id/resolve`；`补打` → `POST /print/tasks/:id/reprint`；均二次确认，成功后刷新列表（沿用 `GET /print/tasks` 的 `status` 过滤参数）。
- **不进 desktop 的**：打印机设备配置（云端设备建档）留 web「打印设备」；本机物理绑定留 desktop「设置」页（现状，不动）。
- **验收**：店长能在 desktop 完成异常确认与补打；打印设备配置仍在 web。

### 3.3 库存（台账 / 采购入库 / 盘点调整）

**目标（2026-12-21 更新）**：货到了门店现场收货建单、盘点录入（**只收集信息**）；审核入库与盘点核对在 web 管理端。

- **台账**：`GET /stock/inventories` 列表（食材名、当前库存、单位），点行看流水 `GET /stock/inventory-movements`。
- **采购建单**：列表 + 「新建采购单」（选商品行、数量、单价，字段与校验复用 shared 的 stock schema）→ `POST /stock/purchases`（DRAFT，不影响库存）；审核入库收口到 web 管理端。
- **盘点录入**：库存台账行「盘点录入」→ 实盘数量 + 备注（选填）→ `POST /stock/inventory-counts`（只快照提交时账面与实盘、不改库存）；「盘点单」页签可看状态/核对人/驳回原因；核对确认/驳回在 web 管理端「盘点核对」页。
- **验收**：建采购单（DRAFT）→ web 审核入库 → 库存变化；盘点录入（PENDING）→ web 核对确认 → 差额调账 + COUNT_ADJUST 流水留痕；桌面令牌调核对接口 403、web 令牌调录入接口 403；全部锁本店。

## 4. web-management 收口：门店菜品对门店管理层只读

**目标**：web 的「门店菜品」不再是店长/厨师长/副厨师长的写入口——写只在 desktop 店长工作台（店长，高频）与总部菜品管理员（web，低频）。

**改法（只动 web 前端，最小改动）**：

1. `StoreMenuView.vue` 三个 `computed` 的准入从「持 `MENU_STORE_WRITE` / `MENU_PRICE_WRITE`」收窄为「**门店管理层之外的上级**」：推荐在 shared 新增语义常量（名字供实现线定，如 `WEB_STORE_MENU_WRITE_ROLES = [SUPER_ADMIN]`）并在 web 页 `hasPermission(...) && hasAnyRole(WEB_STORE_MENU_WRITE_ROLES)`；页面顶部加一行提示：「门店层菜品维护请在收银台『店长工作台 · 本店菜品』操作，本页为总部菜品管理员视图（只读）」。
2. 店长/厨师长/副厨师长在 web 门店菜品页：仍可见列表（只读），写按钮（改价、上下架、沽清）不显示。
3. **后端与权限码不改**：`menu:store:write` / `menu:price:write` 仍默认授给门店管理层——desktop 店长工作台要用同一套接口。
4. 已知局限（如实写）：本轮落地时是**入口收口**（前端可见性 + 约定）。**2026-12-21 已补后端硬拦**（见 §8 末尾「补充」）：桌面端登录（`client=desktop-cashier`）的 refresh token 会话家族记 `client`，其登录 / 刷新签发的 access token 带 `src="desktop-workbench"`；门店菜品写接口要求 `权限码 ∧（SUPER_ADMIN ∨ src=desktop-workbench）`，web 登录令牌（不带 src）一律 403。残余边界：web 与桌面端共用同一套工号密码登录，来源标记由服务端按登录声明的 client 写入，不是硬件级客户端证明。
5. 路由可见性（`PAGE_VISIBILITY.storeMenu` 含门店管理层）保留：店长在 web 仍可**看**本店菜单（只读）。

**验收**：店长/厨师长/副厨师长在 web 门店菜品页看不到改价/上下架/沽清按钮；超管（菜品管理员）仍可写；desktop 店长工作台本店菜品经营不受影响。

## 5. 实施顺序与每步交付（建议给 desktop / web 线）

| 步  | 内容                                                                        | 端      | 交付验证                                      | 建议提交                                               |
| --- | --------------------------------------------------------------------------- | ------- | --------------------------------------------- | ------------------------------------------------------ |
| 1   | 店长工作台窗口加二级页签壳（本店菜品 / 日结 / 打印 / 库存），页签按权限显隐 | desktop | typecheck + lint + build；窗口仍只认店长凭证  | `feat(desktop): 店长工作台二级导航壳`                  |
| 2   | 打印页：任务列表 + 异常确认 + 补打                                          | desktop | 同上 + 真机/联调（有打印任务时）              | `feat(desktop): 店长工作台打印任务`                    |
| 3   | 日结页：列表 + 详情 + 锁定 / 反结（原因必填）                               | desktop | 同上 + 锁定/反结走真接口                      | `feat(desktop): 店长工作台日结锁定`                    |
| 4   | 库存：台账 + 流水 + 采购建单/审核 + 盘点调整                                | desktop | 同上 + 建单→审核→库存变化                     | `feat(desktop): 店长工作台库存采购盘点`                |
| 5   | web 门店菜品对门店管理层只读 + 提示文案                                     | web     | typecheck + lint + build + 单测（角色可见性） | `feat(web): 门店菜品对店长只读（写归 desktop 工作台）` |
| 6   | 每步完成后回写《店长功能与三端归属基线》§5 状态列，并记 `docs/devlog/`      | —       | —                                             | `docs`                                                 |

## 6. 待确认（实现线遇到请回问，不要自行猜）

| #   | 问题                                           | 落地时按的默认（2026-12-21）                                                                                                                                                       |
| --- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 「菜品管理员」是否等同**超管**                 | 按超管实现：`WEB_STORE_MENU_WRITE_ROLES = [SUPER_ADMIN]`（`packages/shared/src/constants/permissions.ts`）。若后续有独立非超管菜品管理员账号，改这一个常量即可（权限码与接口不动） |
| 2   | `POST /settlements/lock` 的 body 与营业日口径  | 以 shared `settlement.ts` 的 schema 为准（实现前已读 schema，未手抄本文）；反结 `{ reason }` 必填 1..200 字                                                                        |
| 3   | `scan-timeout` 是否随 desktop 页面刷新顺带触发 | 已顺带触发：`ManagerPrintView` 的刷新先 `POST /print/tasks/scan-timeout` 再重拉列表；失败不阻断（只刷新列表）。web 打印任务页仍保留原触发                                          |
| 4   | 设备凭证来源标记（后端硬拦 web 写门店菜品）    | **已落地（2026-12-21 补做）**：第一轮按「不做（入口收口）」落地（`5e4fa25`）；随后补了来源标记的后端硬拦，见 §8 末尾「补充」与基线 §1 规则 4 |

## 7. 变更记录

| 日期       | 变更                                                         | 说明                                                         |
| ---------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| 2026-12-21 | 初版                                                         | 按《店长功能与三端归属基线》§5 待办 #2–#5 编写；只设计不实现 |
| 2026-12-21 | §5 六步全部落地；§6 待确认项写入采用的默认；新增 §8 落地对照 | desktop / web 线实现，详见 §8                                |

## 8. 落地对照（2026-12-21）

| 步  | 提交                                                  | 落点                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `4e78c14`                                             | `apps/desktop-cashier/src/modules/store/manager-tabs.ts`（`MANAGER_TABS` / `canViewTab` / `visibleManagerTabs` / `resolveActiveTab` / `canWriteSettlement` / `canWritePurchase` / `canWriteAdjust`）+ `ManagerWorkbenchView.vue` 二级页签条（按权限显隐、无可见页签给空态）                                |
| 2   | `4981edc`                                             | `modules/print/api/print.api.ts`（`createPrintApi`：tasks/task/resolve/reprint/scanTimeout，**不含**设备配置）+ `modules/print/views/ManagerPrintView.vue`（状态筛选、详情时间线、异常确认/补打二次确认、刷新顺带 scan-timeout）                                                                           |
| 3   | `4cca365`                                             | `modules/settlement/api/settlement.api.ts` + `modules/settlement/views/ManagerSettlementView.vue`（默认本月区间、详情汇总 + 审计链、锁定、反结原因必填；`canWrite = settlement:lock 或 pos:daily:write`）                                                                                                  |
| 4   | `8272af5`                                             | `modules/stock/api/stock.api.ts` + `ManagerStockView.vue`（库存二级页签：台账 / 采购入库）+ `ManagerInventoryView.vue`（台账、流水、盘点弹窗）+ `ManagerPurchaseView.vue`（列表、详情、新建采购单（选品读 `GET /store/goods`）、审核入库）；`store.api.ts` 增 `goods()`                                    |
| 5   | `5e4fa25`                                             | `packages/shared/src/constants/permissions.ts` 增 `WEB_STORE_MENU_WRITE_ROLES = [SUPER_ADMIN]`；`apps/web-management/src/modules/store/views/StoreMenuView.vue` 写判定 = `hasAnyRole(WEB_STORE_MENU_WRITE_ROLES) && hasPermission(MENU_STORE_WRITE)` + 只读提示；`test/store-menu-write-gate.test.ts` 7 例 |
| 6   | 本文档 + 基线 §5 状态列 + `docs/devlog/2026-12-21.md` | —                                                                                                                                                                                                                                                                                                          |

- desktop 侧测试：`packages/desktop-cashier/test/manager-{tabs,print-api,settlement-api,stock-api}.test.ts`；每步 `typecheck + lint + test + build` 通过（最终 20 文件 / 144 用例）。
- web 侧测试：`apps/web-management/test/store-menu-write-gate.test.ts`；`typecheck + lint + test` 通过（4 文件 / 37 用例）。
- 调试记录：`ManagerPurchaseView` 选品依赖的 `storeApi.goods()` 原先只在 web 端存在，desktop 的 `store.api.ts` 补了同路径方法（`GET /store/goods`）；API 单测对 `@/api/http` 做 `vi.mock` 以免 node 环境访问 `window.posDesktop`。

### 补充：设备凭证来源标记与后端硬拦（2026-12-21 追加）

入口收口之后补齐后端硬拦，实现「唯一写入口」从团队约定升级为服务端判定：

- **签发层**：登录入参 `loginSchema` 增加可选 `client`（`web` 缺省 / `desktop-cashier`）；`refresh_tokens` 增列 `client`（迁移 `0042_refresh_token_client.sql`），会话家族来源随登录写入、刷新轮换沿用；`signAccessToken` 对 `desktop-cashier` 家族写入 `src: "desktop-workbench"`，web 家族不写 `src`（载荷不变）。桌面端 `authApi.login` 固定上报 `client: desktop-cashier`（POS 主窗口 / 店长工作台 / 后厨屏共用同一登录会话与其签发的桌面令牌）。
- **校验层**：`authenticate` 把 `claims.src` 写入上下文 `tokenSource`；新增 `core/auth/token-source.ts`（`canWriteStoreMenuBySource` / `assertStoreMenuWriteSource`）与 `requireStoreMenuWrite(...permissions)`（`requirePermission` 的来源变体：权限码任一命中 ∧（超管角色 ∨ 桌面端凭证））。
- **落点**：`POST /store/stores/:storeId/goods`（上架）与 `PUT /dishes/stores/:storeId/goods/:goodsId/profile`（门店经营档案）挂 `requireStoreMenuWrite`；`PATCH /store/stores/:storeId/goods/:goodsId`（改价 / 上下架 / 沽清）在 `store.service.updateStoreGoods` 字段级权限之后统一 `assertStoreMenuWriteSource()`；`dish.service.upsertStoreProfile` 同步加二次断言。
- **放行矩阵**：web 店长 / 厨师长 / 副厨师长（有权限码、无 src）→ 403；桌面端店长 / 厨师长 → 200；前厅服务员桌面端仅沽清 200（`pos:floor:write`），改价 / 上架 / 档案 403；超管在 web → 200/201；账号级例外不能绕过来源硬拦（web 授予 `menu:price:write` 仍 403，桌面端同账号放行）。
- **部署注意**：迁移前已存在的桌面端 refresh token 家族 `client` 缺省为 `web`，升级后桌面端需**重新登录一次**才会拿到带来源标记的令牌。
- **测试**：新增 `apps/api/test/store-menu-write-source.test.ts`（19 例：载荷 / web 403 / 桌面放行 / 前厅仅沽清 / 超管 web 放行 / 刷新沿用家族来源 / 账号例外不绕硬拦）；`dish.test.ts`、`store.test.ts`、`operation-log.test.ts`、`rbac-config.test.ts`、`rbac-permissions.test.ts` 中模拟桌面端写操作的登录改传 `client: "desktop-cashier"`（权限断言不变）。
