# 代码质量审查 · web-management 下一步

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-19 |
| 范围 | 本阶段新增代码（stock 模块、Socket.IO 实时化、shared 契约、前端采购/库存页与 KDS、迁移）及其相邻既有代码 |
| 审查基准 | 《系统架构设计》v4.6 §4/§5/§7/§8.3/§12、《后端工程规范》v1.5、《客户端工程规范》v1.1、既有六件套惯例 |
| 定位 | 回答两件事：① 当前代码是否达到"高质量、易于组织维护"；② web-management 下一步做什么 |

---

## 一、总体判断

**结论：功能闭环可靠，风格大体对齐规范；但有几处会持续恶心维护者的结构性问题，值得在下一步动手前先收口。**

做得好的部分（应当保持）：

| 维度 | 证据 |
| --- | --- |
| 模块组织 | stock 按六件套竖切，文件带模块名前缀，route/controller 分离，与架构 §4 一致 |
| 契约单一来源 | 出入参 Zod schema、权限矩阵、枚举/文案常量全部落在 `packages/shared`，前后端同源 |
| 业务正确性 | 采购审核入库在事务内用 PG `ON CONFLICT DO UPDATE` + numeric 算加权成本，规避并发竞态与 JS 浮点误差；流水与账面同源回读 |
| 错误处理 | controller 不写 try-catch，走全局错误中间件；Socket 推送 best-effort，传输失败不回滚已提交业务 |
| 数据隔离 | `resolveStoreScope()` + `assertStoreInScope()` 双重校验，未登录/越店测试覆盖完整 |
| 测试 | 145 项测试含真实 PostgreSQL 与 socket.io-client 集成，不是假数据冒烟 |

需要收口的部分：迁移编号冲突、Drizzle 与 SQL 约束漂移、全仓跨模块门面未落地、Socket 生命周期与事件契约细节、单据日期时区口径。均可在增量迭代中修复，不需要推翻重写。

---

## 二、审查发现（分级清单）

### 必修（P1：影响长期可维护性或文档真实性）

| 编号 | 位置 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| R1 | `docs/design/2026-12-19-web-management下一阶段规划.md` | 任务二原写 `0016_shifts.sql`，但 0016 已被 `0016_stock_adjust_and_seq.sql` 占用 | 后续落库时编号冲突，迁移顺序错乱 | **已同步修正为 `0018_shifts.sql`**（0017 由打印模块 `0017_print.sql` 占用），验收口径改为迁移一致到 0018 |
| R2 | `apps/api/src/modules/stock/stock.table.ts` vs `migrations/0015_inventory.sql` | Drizzle 表定义缺 `quantity >= 0`、`avg_cost >= 0`、`type in (...)` 等 check；SQL 迁移里有 | 后续 `drizzle-kit generate` 会产生意外 diff，或只靠 ORM 建表时约束丢失 | 把 SQL 中的 check 补进 `pgTable` 第三参数，保持 ORM 与迁移一致 |
| R3 | `stock.service.ts`、`stock.repo.ts`、`infra/socket/socket.gateway.ts` | 跨模块直接 import 其他域的 repo/table/scope/service：`employeeRepo`、`storeRepo`、`store.table`、`buildStoreVisibilityContext`、`getAuthState`、`resolveStoreScope`；架构 §4 明确要求"跨模块只走门面" | 模块间形成网状依赖，未来拆服务时接缝失效；infra 反向依赖业务模块，分层方向反了 | 全仓既有代码普遍如此（order/report/kds 同样），属技术债；**先为 store/employee 建 `*.index.ts` 门面，新增代码只走门面，旧代码分批迁移**；Socket 握手所需的身份+范围解析上移到 core/auth 或经门面获取 |
| R4 | `infra/socket/socket.gateway.ts` `JOIN_STORE` handler | async 事件处理器无 try/catch，`socket.join()` 抛错会产生 unhandled rejection | 进程级隐患，且客户端收不到 ack | 包 try/catch，异常时 `ack(false)` 并写 pino 日志 |

### 建议（P2：不改也能跑，但会累积成本）

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| R5 | `KdsView.vue` | 一次操作重复刷新：`liveSignal` 进 queryKey + `invalidateQueries` + `changeStatus` 本地 invalidate + 服务端 `changed` 事件回流 | 统一为"事件到达只 invalidate"；queryKey 去掉 `liveSignal`，本地成功提示与刷新二选一，避免多倍请求 |
| R6 | `web-management/src/api/socket.ts` | `connect` 与 `READY` 各 emit 一次 `JOIN_STORE` | 只在 `READY`（服务端已完成鉴权与初始 Room）后 join，去掉 connect 里的重复订阅 |
| R7 | `constants/socket.ts`、`socket.gateway.ts` | `emitToStore(event: string, ...)` 类型松散；`KdsTicketEventPayload` 是手写 interface 不走 Zod，与"schema 单一来源"原则有偏差 | 事件参数收紧为 `SocketEvent` 联合类型；payload 用 shared Zod schema 推导，emit 侧可选校验 |
| R8 | `socket.gateway.ts` `requestId` | `socket-${userId}` 固定值，同一用户多个连接无法区分 | 用随机 id（如 `crypto.randomUUID()`），便于日志串联 |
| R9 | `stock.service.ts` `nextOrderNo()` | 单号日期用 `new Date()` 本地时区；系统账务口径是北京时区（report 用 `Asia/Shanghai`） | 抽 shared 的业务日期工具或 `Intl.DateTimeFormat('Asia/Shanghai')`，单据日期与日报口径一致 |
| R10 | `constants/permissions.ts` `PAGE_ACCESS_ENDPOINTS` | `stockPurchases`（写）与 `stockPurchasesRead`（读）映射到同一 path，method 未体现 | 改为 `{ path, method }` 结构或按 method 区分，避免未来权限自动测试误判 |
| R11 | 《系统架构设计》§4/§8.3 | 文档写 `apps/admin`，代码与日常称呼是 `apps/web-management` | 更新文档目录名或加别名说明；文档与代码不一致会持续误导新人 |
| R12 | `InventoryView.vue` `onExport()` | 串行逐页拉全量，数据量大时慢且无上限 | 改为有限并发分批，超阈值提示缩小筛选范围 |
| R13 | `constants/stock.ts` `INVENTORY_SCOPE_NOTE` | 文案含"销售扣减待后续任务接入" | 列入下一任务验收项：扣减上线后同步改口径常量，避免前端展示过时说明 |

---

## 三、web-management 下一步

### 3.1 边界判断（重读架构后的结论）

| 端 | 架构定位（§8.3/§8.4/§7.1） | 当前状态 | 判断 |
| --- | --- | --- | --- |
| KDS | Socket.IO 实时接单、状态流转 | 已改为事件驱动 + 断线兜底 | ✅ 符合，保留在 admin 应用内独立布局（客户端规范 §7） |
| 管理后台 | 配置与管理界面 | 订单页仍是"代客下单 + 收款弹窗 + 状态流转"，门店/商品/员工/报表/库存为配置与管理 | ⚠️ 订单页是过渡态越界，应冻结写入功能、保留只读与审计，不再投入新功能 |
| 桌面收银台 | Electron 承接下单、收款、打印代理 | 尚未实现 | 订单写入功能的正确落点，后续接入时复用同一套 API |

**原则**：管理后台不再新增交易写入能力；新增能力围绕"配置、台账、审计、人工兜底"。

### 3.2 任务优先级（建议串行，避免同时改订单写入链路）

#### 任务 A（推荐立即做）：库存成本闭环收尾

现状：规划任务一只完成"采购入库 + 台账 + 盘点"，`SALE`/`RETURN` 流水类型已预留但未接，成本分析页仍是"待接入"空洞。

| 项 | 内容 |
| --- | --- |
| 后端 | 在 `payOrder()` 事务内按订单行 `goods_id` 扣减库存并写 `SALE` 流水；退菜/退款审核时写 `RETURN` 冲回；失败不阻断收款、记告警；成本分析从 `inventories.avg_cost` 取数 |
| 契约 | 新增 `COST_SCOPE_NOTE`（毛利公式、成本取数口径）到 shared，前后端同源；同步 R13 文案 |
| 前端 | 成本分析页用真实成本替代手填标准价，保留人员成本；库存流水可下钻到订单/采购来源 |
| 测试 | 负库存拦截、重复扣减/冲回幂等、并发扣减、越店 403、成本页口径与流水对账 |
| 验收 | 采购入库 → 代客下单收款 → 库存扣减 → 退菜冲回 → 成本分析页显示真实毛利 |
| 关联修复 | 同批修 R2/R3/R9（都触碰 stock/order），R1 已修 |

#### 任务 B：管理后台边界归位 + 配置管理能力

| 项 | 内容 |
| --- | --- |
| 订单页收敛 | 冻结新建/收款/状态流转入口，保留列表、详情、审计；标注"过渡态，交易请在收银台操作" |
| 打印任务管理 | 任务列表（待下发/已下发/已打印/失败/结果未知）、**结果未知人工确认后补打**（架构 §7.1 红线：发出后无回执不得自动重试）、门店打印设备配置 |
| 权限配置视图 | 角色-权限矩阵只读展示与变更入口（复用 shared `PAGE_ACCESS` 与 RBAC 有效权限集口径） |
| 依赖 | 后端 `print` 模块最小接口（BullMQ + Electron 回执）；可与桌面端并行设计 |
| 验收 | 后台不再有交易写入口；打印结果未知任务可人工补打且有审计留痕 |

#### 任务 C：班次日结与收银交接

原规划任务二，编号顺延为 0018（0017 由打印模块占用）。按端际边界收敛：开班/结班/交接归 desktop，本阶段落地为 `0018_settlements.sql` + settlement 模块（日结锁定/反结/审计/写入闸门/当日汇总），不建 shifts 主表。验收：日结锁定 → 锁定后拒绝收款与售后 → 填原因反结 → 跨日单按下单日归属判断。详见 `docs/design/2026-12-19-C日结锁定与桌面端模拟-审查反思.md`。

### 3.3 明确不在本阶段

会员/储值（依赖顾客端）、桌台会话（依赖收银端）、支付网关（依赖外部渠道）、BOM/批次/效期（供应链二期）、外卖平台对接（二期独立模块）。

### 3.4 节奏建议

1. **先做任务 A**，并把 R2/R3/R9 的修复并入同一批 review，避免重复动 stock/order。
2. 任务 A 验收后启动任务 B，先把订单页写入口冻结（低风险、立即止住越界），再接打印任务管理。
3. 任务 C 在设计阶段完成契约与表结构，等 A 稳定后开工。

---

## 四、备注

- 审查定位是"让代码更好维护"，不是推翻重写：现有六件套、共享契约、测试基线均达到项目规范，问题集中在跨模块边界与工程细节。
- 验证基线：审查时为 15 文件 / 145 项通过；成本闭环后为 16 文件 / 149 项；打印任务管理后为 **18 文件 / 166 项全部通过**；三包 typecheck、web build/lint 通过。

---

## 五、端际边界重析（2026-12-19 补充）

### 5.1 边界模型（用户拍板）

> **一朵云（`apps/api` 唯一事实源）+ 五个操作面**：小程序（顾客）、APP（员工移动）、**desktop（店内操作主端）**、**web-management（店外管理端）**、KDS（后厨大屏）。
> 端与端之间**不直连**，全部通过 ①业务事件（API 内领域事件）②共享口径包（`packages/shared`）③Socket.IO 通道 联动。

由此得到一条判断规则：**写入动作按"在哪发生"归端；读取/配置/审计按"谁需要管"归端；跨端状态一律经 API 落地后再分发。**

### 5.2 A / B / C 重析

| 任务 | 原定位 | 新边界下的调整 | 结论 |
| --- | --- | --- | --- |
| **A 库存成本闭环** | 后端扣减钩子 + 成本页 | 扣减由 **API 的收款业务事件**触发（`payOrder` 事务内），来源可以是 desktop 的收款请求，但事实源只有 API；web-management 只**读取**成本分析结果 | ✅ 保留，且最符合"店外管理端"定位；继续优先 |
| **B 边界归位 + 配置管理** | 订单页冻结 + 打印任务管理 + 权限配置 | 订单写入动作归 **desktop**，web-management 撤掉代客下单/收款/状态流转；打印任务管理改写为"异常任务确认/补打审批"，补打指令由 API 经 Socket.IO 下发给 desktop，**web 不直连桌面端**；权限配置属店外管理，保留 | ✅ 保留，打印部分按"审批 + 事件下发"重定义 |
| **C 班次日结** | 后台开班/结班 + 日结 | **开班、结班、交接班是店内操作，归 desktop**；web-management 只做日结锁定/反结、班次汇总查看与异常审计。原规划中"后台开班/结班"需从 web 任务挪到 desktop 任务 | ⚠️ 范围收缩，接口仍由 API 统一提供，两端各取所需 |

### 5.3 联动方式对照

| 场景 | 业务事件（API） | 共享口径包 | Socket.IO |
| --- | --- | --- | --- |
| 收款 → 扣库存 | `payOrder` 提交后同事务内写 SALE 流水 | `COST_SCOPE_NOTE` / `INVENTORY_MOVEMENT_TYPES` | — |
| 收款 → KDS 接单 | `payOrder` 提交后推送 | `SOCKET_EVENTS` / payload schema | `kds:ticket:new` → 门店 Room |
| 补打审批 → 门店执行 | API 记审批并生成打印任务 | 打印状态/权限常量 | 任务下发 → desktop Room，回执反向 |
| 班次开结 → 日结视图 | API 落 `shifts` / `daily_settlements` | 北京自然日口径常量 | 状态变更可推送给 web 刷新 |

> 结论：继续从任务 A 开工。web-management 本轮交付 = 后端成本事件闭环 + 店外成本分析页；随后做 B 的订单页写入口冻结。

---

## 六、本轮实施记录（2026-12-19 17:00）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 任务 A 库存成本闭环 | ✅ 完成 | 收款同事务扣减写 SALE、退菜写 RETURN；成本分析页填实真实加权成本；`GET /reports/cost` 由 API 唯一聚合 |
| 任务 B 订单页写入口冻结 | ✅ 完成 | `OrderView.vue` 改为店外只读视图，移除代客下单/收款/状态流转，保留详情、收款审计、售后入口 |
| 任务 B 打印任务管理 | ✅ 完成 | print 模块六件套 + 迁移 0017 + Socket 下发/回执/注册；状态机五态、结果未知禁止自动重试、补打生成新任务；两个店外管理视图 |
| 任务 C 日结锁定 | ✅ 已完成 | 收敛为日结锁定（0018_settlements）：锁定/反结/审计/写入闸门/当日汇总；开班结班归 desktop 本阶段不建；审查修口径漂移与并发竞态 |
| R1 迁移编号 | ✅ 已修 | 规划文档 shifts 顺延为 `0018_shifts.sql`（0017 由 `0017_print.sql` 占用） |
| R2 ORM/SQL 约束漂移 | ✅ 已修 | `stock.table.ts` 补齐 check 约束 |
| R3 跨模块门面 | ⏳ 分批 | 全仓技术债，新增代码先走门面，旧代码逐步迁移 |
| R9 单号日期时区 | ✅ 已修 | 采购单号按北京自然日生成 |

### 17:00 追加：任务 B 打印任务管理

- **动手前先检索资料**（`docs/design/2026-12-19-打印任务管理技术方案.md`）：确认状态机设计、「发出前可自动重试 / 发出后无回执转结果未知且禁止自动重试」边界、`retail-print-kit` 选型、Socket.IO at-most-once 需应用层保证投递。
- **三种确认分层**：L1 Socket ACK（收到数据，可重投）≠ L2 数据交给打印机 ≠ L3 出纸回执；只有 L3 `printed` 能推进到成功终态。业界常见「超时无 ACK 自动重试」对热敏小票会造成重复出单，本方案坚持架构的保守取舍。
- **后端**：迁移 `0017_print.sql`（设备/任务/审计三表 + 单号序列）；print 六件套；五态状态机与合法流转表（shared 单一事实源）；回执按 taskNo 幂等；补打新建任务（新 task_no、attempt+1、root 链）而非复用；SENT 超时扫描转 UNKNOWN；socket 网关新增 register/ack/dispatch 三个事件，回执越店校验 + 全处理器 try/catch；`core/jobs/print-timeout.ts` 30 秒扫描。
- **前端**：`print.api.ts` + `PrintTasksView.vue`（任务列表/状态筛选/详情时间线/人工确认/补打审批）+ `PrintersView.vue`（设备配置/启停），路由挂到「资源管理」。
- **关键取舍**：新任务/补打仅在门店 Room 有在线客户端时才 dispatch，否则保持 PENDING 等重连补发，避免误转 UNKNOWN；重连只补 PENDING，绝不补 SENT/UNKNOWN。

验证（含本轮）：后端 **18 文件 / 166 项全部通过**；三包 typecheck、web build/lint 全过；两库迁移到 0017（print）。
