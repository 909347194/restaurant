# 餐饮管理系统 · RBAC 动态有效权限集改造方案

| 项目 | 内容 |
| --- | --- |
| 文档版本 | v1.1（已落地） |
| 创建日期 | 2026-12-19 |
| 文档状态 | **已实施完成**（2026-12-19，提交 `9835f6d`/`69a34db`/`7b28879`）。实施结论与方案差异见《权限管理现状与最终方案》末尾「实施结果」 |
| 适用范围 | `apps/api`（鉴权内核）、`packages/shared`（权限码常量）、`apps/web-management`（菜单可见性配套） |
| 明确不碰 | `apps/desktop`（店内操作主端，由对端负责，仅通过契约协同） |
| 依据文档 | 《系统架构设计》7.3、《组织与权限设计》3/4/5 节、《后端工程规范》5/9 节 |

> 一句话目标：把当前「JWT 只装身份 ✓，但鉴权仍靠代码里写死的角色数组」的现状，改造成「**配置时算好有效权限集、请求时 O(1) Set 命中、改权限不等令牌过期**」的目标态，且不破坏现有 200 项测试与数据范围隔离。

---

## 目录

1. [结论先行](#1-结论先行)
2. [现状差距盘点（精确）](#2-现状差距盘点精确)
3. [目标数据模型](#3-目标数据模型)
4. [有效权限集算法](#4-有效权限集算法)
5. [缓存与失效设计](#5-缓存与失效设计)
6. [请求链路改造](#6-请求链路改造)
7. [45 处调用点迁移计划](#7-45-处调用点迁移计划)
8. [权限对齐测试重写策略](#8-权限对齐测试重写策略)
9. [前端配套（二期 —— 立即跟，不拆迭代）](#9-前端配套二期--评审决定立即跟不拆迭代)
10. [风险、回滚与验收标准](#10-风险回滚与验收标准)
11. [工作量估算与实施顺序](#11-工作量估算与实施顺序)

---

## 1. 结论先行

设计文档早在 v1.4 就把 RBAC 目标态定死了，代码也**提前埋好了两个关键接口**，但鉴权主链路一直没接上：

| 已就绪（无需重做） | 缺口（本方案要补） |
| --- | --- |
| JWT 只装 `sub` / `ver`，不装角色权限 ✅ | 缺 `role_permissions` / `role_inherits` 两张配置表 |
| ALS `RequestContext.permissions?: Set<string>` 字段已预留 ✅ | 全代码**无人写入、无人读取** `ctx.permissions` |
| `ioredis` 依赖已安装、`REDIS_URL` 已进 env ✅ | 业务侧**没有 Redis 客户端实例**，缓存层要新建 |
| `authenticate` 每次请求查库取实时状态 ✅ | 这是「改权限不等令牌过期」的地基，必须保留 |
| `employees.roles` 存角色数组 ✅ | 角色字段**不能删**——数据范围判定（超管/财务跨店）仍依赖它 |

**核心判断**：这不是推倒重来，而是**接线 + 加表 + 分批换中间件**。最关键的一条红线是 **`employees.roles` 与权限判定职责分离**——角色继续管「能看哪家店的数据」，权限码管「能不能做这个动作」，两者独立生效（架构设计 7.3、组织设计 4 节）。

---

## 2. 现状差距盘点（精确）

### 2.1 鉴权调用点分布

`requireRoles(` 在 `apps/api/src` 共出现 **48 处文本**（含 1 处定义、2 处注释、**45 处实际调用**），分布在 **13 个文件**：

| 分类 | 处数 | 文件与来源 |
| --- | --- | --- |
| 引用 `PAGE_ACCESS` 矩阵 | 19 | `print.route.ts`×1、`finance.route.ts`×1、`settlement.route.ts`×4、`order-adjustment.route.ts`×1、`employee.route.ts`×1、`report.route.ts`×4、`stock.route.ts`×5、`store.route.ts`×2 |
| 引用 `POS_ACCESS` 矩阵 | 8 | `table-session.route.ts`×5、`cash-shift.route.ts`×3 |
| 硬编码 `ROLE_CODES.SUPER_ADMIN` | 18 | `store.route.ts` 的组织/分类/商品/SKU/选项/作用域配置接口 |
| 定义 / 注释（非调用） | 3 | `auth.middleware.ts:66` 定义；`print.service.ts:11`、`store.service.ts:671` 注释 |

其中硬编码的 18 处是**最大的技术债**：`store.route.ts` 里每个总部配置接口都直接写 `requireRoles(ROLE_CODES.SUPER_ADMIN)`，绕过了 `PAGE_ACCESS` 单一事实源，权限对齐测试第 2 层防线（防硬编码）目前只检查 13 个已知文件，没覆盖这批。

### 2.2 逐条对照设计口径

| 设计要求（出处） | 现状 | 差距 |
| --- | --- | --- |
| 权限标识 `resource:action`（架构 7.3） | 无权限码概念，只有 `RoleCode` 数组 | 需新增权限码常量体系 |
| 两张配置表（架构 7.3） | 迁移止于 `0021`，无相关表 | 新增 `0022` 迁移 |
| 配置时算有效权限集、请求时 O(1)（架构 7.3） | 请求时 `roles.some()`，无继承展开 | 新增计算模块 + 缓存 |
| `ctx.permissions (Set)`（架构 7.3） | 字段预留，无人写入 | `authenticate` 内加载并注入 |
| `requirePermission(p)`（架构 7.3 / 规范 9 节） | 不存在 | 新增中间件，分批替换 |
| Redis 缓存 `rbac:eff:{role}` + `rbac:version`（架构 7.3） | 无客户端实例 | 新建 Redis 客户端 + 缓存模块 |
| 店长动态全量并集（组织 3 节） | 靠 `STORE_MANAGEMENT_ROLES` 静态数组近似 | 改为继承边 / 并集算法 |
| JWT 不装角色权限（架构 7.3） | 已符合 | **保持不动** |
| 数据范围与权限分离（组织 4 节） | 靠 `ctx.storeId` + `resolveStoreScope` | **保持不动** |

---

## 3. 目标数据模型

### 3.1 新增迁移 `0022_rbac_permissions.sql`

```sql
-- 0022：RBAC 动态权限集配置表
-- 角色编码用文本存（与 shared 的 RoleCode 对齐），权限码统一 resource:action 格式。

-- 直接授权：某个角色被显式授予某个权限码
CREATE TABLE IF NOT EXISTS role_permissions (
  role       varchar(32) NOT NULL,
  permission varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role, permission)
);

-- 继承关系：child 继承 parent 的全部权限（RBAC1）
-- 副厨师长→厨师长、经理→员工、厨师长→员工 等；店长走多继承边（见 4.2）
CREATE TABLE IF NOT EXISTS role_inherits (
  child  varchar(32) NOT NULL,
  parent varchar(32) NOT NULL,
  PRIMARY KEY (child, parent),
  CONSTRAINT chk_no_self_inherit CHECK (child <> parent)
);

-- 无 FK 到 employees.roles：角色是枚举字符串，不是行引用；
-- 用 CHECK + 应用层校验（shared 的 ALL_ROLE_CODES）防止非法角色入库。
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions (role);
CREATE INDEX IF NOT EXISTS idx_role_inherits_child ON role_inherits (child);
```

**为什么不加 `store_id`**：有效权限集是角色维度、跨店共享。架构设计 7.3 明确「RBAC 有效权限集缓存键不带 `store_id`」，配置表同理——门店差异由数据范围层管，不混进权限表。

### 3.2 权限码清单（与现有矩阵一一映射）

在 `packages/shared/src/constants/permissions.ts` 新增 `PERMISSIONS` 常量，并建 `PAGE_ACCESS_KEY → 权限码` 映射，作为 seed 的单一事实源：

| 现有门槛 | 权限码 | 现有放行角色（seed 默认值） |
| --- | --- | --- |
| `PAGE_ACCESS.employees` | `employee:manage` | SUPER_ADMIN |
| `PAGE_ACCESS.financePayroll` | `payroll:read` | FINANCE, SUPER_ADMIN |
| `PAGE_ACCESS.reportSales` | `report:sales:read` | FINANCE, SUPER_ADMIN, 门店管理层 |
| `PAGE_ACCESS.orderAdjustments` | `order:adjust:write` | FINANCE, SUPER_ADMIN |
| `PAGE_ACCESS.fundsDaily` | `report:funds:read` | FINANCE, SUPER_ADMIN, 门店管理层 |
| `PAGE_ACCESS.reportCost` | `report:cost:read` | FINANCE, SUPER_ADMIN |
| `PAGE_ACCESS.stockPurchases` | `stock:purchase:write` | SUPER_ADMIN, STORE_MANAGER |
| `PAGE_ACCESS.stockPurchasesRead` | `stock:purchase:read` | SUPER_ADMIN, STORE_MANAGER, FINANCE |
| `PAGE_ACCESS.stockAdjust` | `stock:adjust:write` | SUPER_ADMIN, STORE_MANAGER |
| `PAGE_ACCESS.printManagement` | `print:manage` | SUPER_ADMIN, STORE_MANAGER |
| `PAGE_ACCESS.diningTables` | `table:config:write` | SUPER_ADMIN, STORE_MANAGER |
| `PAGE_ACCESS.dailySettlement` | `settlement:lock` | SUPER_ADMIN, STORE_MANAGER |
| `PAGE_ACCESS.dailySettlementRead` | `settlement:read` | SUPER_ADMIN, STORE_MANAGER, FINANCE |
| `POS_ACCESS.floor` | `pos:floor:write` | 门店管理层 + STAFF |
| `POS_ACCESS.cashier` | `pos:cashier:write` | STORE_MANAGER, MANAGER |
| `POS_ACCESS.dashboard` | `pos:dashboard:read` | 门店管理层 |
| `POS_ACCESS.shiftRead` | `pos:shift:read` | STORE_MANAGER, MANAGER, FINANCE, SUPER_ADMIN |
| `store.route.ts` 18 处硬编码 | `store:config:write` | SUPER_ADMIN（全部 18 处共用一个权限码） |
| 店长经营特权 | `price:write` / `staff:read:store` / `approval:discount` 等（按需扩展） | 按《组织与权限设计》6 节逐个定义 |

> **工程取舍**：`PAGE_ACCESS` / `POS_ACCESS` 代码矩阵**保留不删**，降级为「seed 默认值 + 测试基线」；运行时鉴权不再直接读它们，改读权限码。这样「单一事实源」从代码矩阵平滑迁移到配置表，同时保留默认值可追溯。`PAGE_VISIBILITY` 是纯前端菜单门槛，后端无对应接口，二期再决定是否切权限码。

### 3.3 Seed 策略

新增 `apps/api/src/infra/db/seed-rbac.ts`：

1. 遍历上表，把每个权限码按「现有放行角色」写入 `role_permissions`；
2. 写继承边：`MANAGER→STAFF`、`HEAD_CHEF→STAFF`、`DEPUTY_HEAD_CHEF→HEAD_CHEF`，以及店长多继承边（见 4.2）；
3. 全部用 `INSERT ... ON CONFLICT DO NOTHING`，**绝不覆盖**管理员后续在配置界面做的改动；
4. 在 `db:seed` 命令里挂载，并在测试库重置流程中调用。

---

## 4. 有效权限集算法

### 4.1 通用递归（配置时执行一次）

```
effective(role):
  direct  = role_permissions[role]
  parents = role_inherits[child=role].parent
  return direct ∪ ⋃ effective(parent)     # 带 visited 集合防环
```

### 4.2 店长动态并集：用多继承边等价实现

设计文档 7.3 的伪代码对店长做了特判：

```
if role == 店长:
  return union(effective(r) for r in 门店角色) ∪ 店长独有权限
```

**本方案建议用多继承边实现同一语义，不写特判分支**：在 `role_inherits` 里给店长建四条边——

```
STORE_MANAGER → STAFF
STORE_MANAGER → MANAGER
STORE_MANAGER → HEAD_CHEF
STORE_MANAGER → DEPUTY_HEAD_CHEF
```

店长独有经营特权（`price:write` 等）仍走 `role_permissions` 直接授权。于是通用递归公式天然覆盖店长：

```
effective(STORE_MANAGER) = direct(店长) ∪ effective(员工) ∪ effective(经理)
                           ∪ effective(厨师长) ∪ effective(副厨师长)
```

**收益**（比特判更优）：

- 「任一门店角色加权限，店长自动跟上」由继承边天然保证，无需维护「门店角色清单」常量；
- 递归算法只有一套，无 `if role == 店长` 分支，测试面更小；
- 「副厨师长继承厨师长」与「店长汇聚门店角色」用同一张表表达，模型统一。

> 这与《组织与权限设计》3 节「店长不进单继承链」不冲突：那条约束说的是**单继承树**表达不了店长；`role_inherits` 是多对多表，用多条边表达「多父汇聚」正是它的设计意图。若评审坚持按文档字面特判，可退回方案 A（代码特判 + 维护门店角色常量），二者结果等价。

### 4.3 超管与财务

- **超管**：seed 时把全部权限码直接授给 `SUPER_ADMIN`（全局全量），不进门店继承树。其所有操作全量审计（组织设计 7 节的兜底约束）保持现状。
- **财务**：只授 `report:sales:read` / `report:funds:read` / `report:cost:read` / `payroll:read` / `order:adjust:write` / `stock:purchase:read` / `settlement:read` / `pos:shift:read` 等只读码，不授任何 `:write` 经营权限。跨店范围由数据范围层控制，本层不管。

### 4.4 循环检测

递归入口维护 `visited: Set<RoleCode>`，遇到已在路径中的角色直接跳过并记录告警日志。seed 数据由代码生成、无环；但配置界面若开放继承编辑，必须在写入时做环检测（并记录为二期待办）。

---

## 5. 缓存与失效设计

### 5.1 缓存键

| 键 | 值 | TTL | 说明 |
| --- | --- | --- | --- |
| `rbac:version` | 整数（全局版本号） | 不过期 | 配置变更时 `INCR`，触发全量逻辑失效 |
| `rbac:eff:{version}:{role}` | 该角色有效权限码 JSON 数组 | 1 小时 | **键带版本号**，递增版本号后旧键自然淘汰，无需 SCAN 删除 |
| `rbac:eff:{version}:{role}:union` | 店长并集缓存（走同一套键即可） | 1 小时 | 多继承边方案下与普通角色同构，无需单独键 |

> 架构设计 7.3 写的键是 `rbac:eff:{role}`；本方案在键中插入 `{version}` 段，是为了让「递增全局版本号 = 全量失效」变成 O(1) 操作，避免 `SCAN rbac:eff:*` 的键空间扫描。**这是等价优化，语义不变**，评审时可确认。

### 5.2 失效触发矩阵

| 触发事件 | 动作 | 依据 |
| --- | --- | --- |
| 改 `role_permissions` / `role_inherits` | `INCR rbac:version`（全量失效） | 架构 7.3 |
| 任一门店角色权限变更 | 店长并集自动重算（多继承边，随版本号失效） | 组织 3 节 |
| 员工调岗（改 `employees.roles`） | **无需操作** —— `authenticate` 每次查库取实时角色，下次请求按新角色取缓存 | 架构 7.3「调岗删用户缓存」在本实现下天然满足 |
| 员工调店（改 `store_id`） | 数据范围变化，与权限缓存无关；若日后加门店级用户缓存，需同步清理 | 组织 8 节 |
| 改密 / 停用 / 注销 | 现有 `tokenVersion` + 状态校验已覆盖，权限层不动 | 架构 7.1 |

### 5.3 降级策略（Redis 不可用）

| 策略 | 选择 | 理由 |
| --- | --- | --- |
| fail-open（放行） | ❌ 不采用 | 越权风险，安全红线 |
| fail-closed（全 403） | ❌ 不采用 | 可用性差，Redis 抖动即全站不可用 |
| **降级查库重算** | ✅ 采用 | Redis 挂掉时直接走 `effective(role)` 查表计算，不缓存。慢但正确，且请求链路本来每次就查一次库 |

实现上，缓存模块提供 `getEffectivePermissions(role): Promise<Set<string>>`，内部 try Redis → catch 降级查库，并打点告警。业务中间件无感知。

### 5.4 Redis 客户端落地

新建 `apps/api/src/infra/cache/redis.client.ts`：

- 用已装的 `ioredis`，读 `env.REDIS_URL`；
- 进程启动时连接，失败只告警不退出（配合降级策略）；
- 提供 `get / set / incr / del`，统一加 `rbac:` 前缀的 key builder；
- 测试环境：当前测试跑在真实 PostgreSQL 上（`permission-alignment.test.ts` 直接连库），Redis 测试实例需 CI 提供；若 CI 无 Redis，降级查库路径会自动兜底，测试仍可通过——这是降级策略的额外收益。

---

## 6. 请求链路改造

### 6.1 目标链路（架构 7.3 原文）

```
authenticate(JWT)        → ctx.userId / ctx.identityType / ctx.storeId / ctx.roles
loadPermissions          → 查用户角色 → 取各角色有效权限集 → ctx.permissions (Set)
requirePermission(p)     → ctx.permissions.has(p) ? 放行 : 403
repository               → ctx.storeId 自动过滤（数据范围，与权限无关）
```

### 6.2 `loadPermissions` 放在哪：并入 `authenticate`

**建议把权限加载并入 `authenticate` 函数尾部，而不是单挂一个 middleware**。理由：

- 单挂 middleware 容易在某个路由漏挂 → `ctx.permissions` 为空 → 误 403，且难排查；
- `authenticate` 已是所有业务路由的必经入口，并入后 100% 覆盖；
- 现有 `authenticate` 每次已经查库取 `getAuthState`，角色来源是实时的，紧接着按角色取权限集是自然延续。

```ts
// auth.middleware.ts 改造后（示意）
const ctx = getContext();
ctx.userId = state.authUser.id;
ctx.identityType = "employee";
ctx.storeId = state.authUser.storeId ?? undefined;
ctx.roles = state.authUser.roles;
ctx.permissions = await loadPermissions(state.authUser.roles); // 新增：合并各角色有效权限
ctx.mustChangePassword = state.authUser.mustChangePassword;
next();
```

`loadPermissions` 内部：`Promise.all(roles.map(getEffectivePermissions))` → 合并成一个 `Set<string>`。**多角色取并集**，与组织设计 2 节「一人多岗权限取并集」一致。

### 6.3 `requirePermission` 实现

```ts
/**
 * 权限准入：只做 ctx.permissions.has()，不查库、不递归。
 * 多参数语义：默认任一命中即放行（对齐现有 requireRoles 的 some 语义）；
 * 需要「同时具备」的场景显式传 { all: true }。
 */
export function requirePermission(
  ...permissions: string[]
): (req: Request, res: Response, next: NextFunction) => void {
  return (_req, _res, next) => {
    const owned = getContext().permissions;
    if (!owned || !permissions.some((p) => owned.has(p))) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "无权限执行此操作", 403);
    }
    next();
  };
}
```

**兼容期**：保留 `requireRoles` 原样但标注 `@deprecated`，两类中间件并存。分批迁移期间，新代码一律用 `requirePermission`，老代码逐步替换，全部迁完后删除 `requireRoles`。

### 6.4 不变量（改造中必须守住）

- JWT claims 结构不变（`sub` / `ver` / `iat` / `exp`），**不往里塞角色或权限**；
- `ctx.storeId` 与 `resolveStoreScope` / `assertStoreInScope` / `requireWritable` 逻辑不变；
- `employees.roles` 字段不动，继续作为「身份所属角色」的存算来源；
- 404 / 错误中间件顺序不变（`app.ts` 的装配顺序是硬约定）。

---

## 7. 45 处调用点迁移计划

### 7.1 分批处理

| 批次 | 范围 | 处数 | 迁移方式 | 等价性保障 |
| --- | --- | --- | --- | --- |
| **A** | `PAGE_ACCESS` 引用（19 处） | 19 | `requireRoles(...PAGE_ACCESS.x)` → `requirePermission(PERMISSIONS.x)` | seed 时按 `PAGE_ACCESS.x` 角色数组写入权限码，行为天然等价；运行时对齐测试 7 角色全量验证 |
| **B** | `store.route.ts` 硬编码 SUPER_ADMIN（18 处） | 18 | 统一 → `requirePermission(PERMISSIONS.STORE_CONFIG_WRITE)` | 该权限码只授 SUPER_ADMIN；补充测试断言这 18 个接口拒绝非超管 |
| **C** | `POS_ACCESS` 引用（8 处） | 8 | `requireRoles(...POS_ACCESS.x)` → `requirePermission(PERMISSIONS.x)` | seed 按 `POS_ACCESS.x` 写权限码；`table-session` / `cash-shift` 现有集成测试覆盖 |
| **D** | 收尾 | — | 删除 `requireRoles`、清理 2 处注释、更新权限对齐测试第 2 层防线 | 全量测试回归 |

### 7.2 机械迁移的边界

- **可机械替换**：所有 `requireRoles(...PAGE_ACCESS.x)` 和 `requireRoles(...POS_ACCESS.x)`——因为 seed 数据就是从这两个矩阵生成的，语义严格等价；
- **已逐接口核对**：`store.route.ts` 的 18 处硬编码全部是**总部配置类**接口（组织树/分类/品牌商品库/分发范围/品牌 SKU/选项组），**没有一处该放开给店长**——店长管经营（本店改价/上下架），系统级配置归超管（《组织与权限设计》7 节）。统一映射到 `store:config:write`，仅授超管。核对明细见 [附录 A](#附录-a-18-处硬编码逐接口核对结论)。
- **不动**：`requirePasswordChanged`、`authenticate`、`resolveStoreScope` 等无关中间件。

> **勘误**：本方案 v1.0 初稿此处曾写「如门店菜品维护该放开给店长」，这是**错误示例**——门店菜品接口（`store.route.ts:92-95`）不在这 18 处硬编码内，它本来就没有 `requireRoles` 门槛、靠 `store.scope` 开放给门店职能线。真正的问题不是"没放开"，而是"放太开"（见附录 B 的越权漏洞）。

### 7.3 迁移节奏

每批一个独立 commit，每批完成后立即跑：

```bash
pnpm --filter @restaurant/api test          # 23 文件 / 200 项，必须全绿
pnpm --filter @restaurant/api typecheck
pnpm --filter @restaurant/shared typecheck
```

任何一批出现红测就停在该批修复，不带病进入下一批。

---

## 8. 权限对齐测试重写策略

现有 `apps/api/test/permission-alignment.test.ts` 的三层防线要随改造演进，**不能简单删除**：

| 防线 | 现状 | 改造后 |
| --- | --- | --- |
| 1. 矩阵内容精确 | 逐条断言 `PAGE_ACCESS` / `PAGE_VISIBILITY` 角色集合 | **保留**——`PAGE_ACCESS` 仍是 seed 基线，防止误改默认配置；新增断言 seed 后 `role_permissions` 表内容与矩阵一致 |
| 2. 防硬编码漂移 | 断言路由源码引用 `PAGE_ACCESS.x` | **改写**——断言路由源码引用 `PERMISSIONS.x`（权限码），不再引用 `requireRoles`；新增断言：`apps/api/src` 全域不再出现 `requireRoles(` |
| 3. 运行时行为 | 7 角色 × 13 端点逐个 200/403 | **保留且强化**——这是迁移等价性的最强 guardian，扩展到覆盖批次 B 的 18 个配置接口 |

新增测试文件 `apps/api/test/rbac-effective-permissions.test.ts`（纯单测，不依赖 HTTP）：

- 继承展开正确：经理自动拥有员工权限、副厨师长自动拥有厨师长权限；
- 店长并集正确：给厨师长新增一个权限后，店长无需改动即拥有；
- 循环检测：构造环时算法不死循环且记录告警；
- 多角色并集：同时授 `MANAGER` + `HEAD_CHEF` 的用户拥有两者全部权限；
- 缓存失效：改配置递增版本号后，新请求拿到新权限集；
- 降级路径：Redis 抛错时 `getEffectivePermissions` 仍返回正确结果。

---

## 9. 前端配套（二期 —— 评审决定：立即跟，不拆迭代）

> 评审决策 4 已定：二期与后端一期**同批交付**，不再是"可选"。本节内容按必做项执行。
>
> 原分期设想是一期只动后端鉴权内核、前端菜单暂不改（`employees.roles` 保留、`/auth/me` 仍下发角色、`hasAnyRole` 继续工作，不会破窗）。现改为两期合并推进，但**实施顺序仍建议后端 P0 跑通后再切前端**，以便每步都有可回归的绿测基线。

**但有一致性缺口必须说清**：如果后端权限已可动态配置，而前端菜单仍按静态角色数组显示，就会出现「菜单看得见、接口却 403」的错位。因此建议紧接着做二期：

| 改动点 | 内容 |
| --- | --- |
| `packages/shared/src/schemas/auth.ts` | `authUserSchema` 新增 `permissions: string[]` 字段 |
| `apps/api` 登录 / `/auth/me` | 返回体带上当前用户合并后的有效权限集 |
| `apps/web-management/src/modules/auth/stores/auth.store.ts` | 新增 `hasPermission(p)`，保留 `hasAnyRole` 兼容旧调用 |
| `apps/web-management/src/router/routes.ts` | `meta` 从 `roles` 逐步改为 `permissions`（或双轨并存过渡） |
| `PermissionMatrixView.vue` | 从「只读展示静态矩阵」升级为「展示当前生效的权限配置」（可选） |

注意：二期会触发权限对齐测试第 2 层防线中「前端 routes.ts 引用 `PAGE_ACCESS` / `PAGE_VISIBILITY`」的断言，需同步改写为引用权限码。**二期完成后才真正实现「改权限配置 → 菜单与接口同步变化」的闭环**。

---

## 10. 风险、回滚与验收标准

### 10.1 风险与缓解

| 风险 | 后果 | 缓解 |
| --- | --- | --- |
| 漏挂权限加载 | `ctx.permissions` 为空 → 全 403 | 并入 `authenticate`，100% 覆盖；单测断言每个业务请求都有 permissions |
| Redis 不可用 | 全站鉴权失败 | 降级查库重算（5.3），慢但正确 |
| 缓存失效不及时 | 改权限不生效 | 键带版本号，O(1) 全量失效；新增失效单测 |
| 店长并集算错 | 漏配（少权限）或越权（多权限） | 多继承边 + 并集单测 + 7 角色运行时测试 |
| 前端菜单与接口错位 | 菜单可见但 403 | 二期把菜单切到权限码；一期期间文档标注此已知缺口 |
| 硬编码 18 处误放开 | 店长拿到总部配置权 | 迁移前逐接口核对授权范围，结论写附录；测非超管 403 |

### 10.2 回滚

- 每批独立 commit，回滚 = revert 单批，前批成果保留；
- `requireRoles` 在批次 D 之前一直保留，可随时把个别接口切回；
- 配置表迁移 `0022` 只增表不改旧表，回滚时 `DROP TABLE role_permissions, role_inherits` 即可，`employees.roles` 数据全程未动；
- 不需要数据回滚（seed 是 `ON CONFLICT DO NOTHING`，未覆盖任何业务数据）。

### 10.3 验收标准（全部满足才算完成）

1. `pnpm --filter @restaurant/api test` 全绿（现有 200 项 + 新增 RBAC 单测）；
2. 权限对齐测试三层防线全部通过（第 2 层按 8 节改写）；
3. 45 处调用点迁移后，7 角色 × 全部相关端点的 200/403 行为与迁移前**逐个一致**；
4. 动态验证：直接改 `role_permissions` 后，**不重启、不等令牌过期**，下一次请求立即按新权限放行/拒绝；
5. 店长验证：给厨师长新增一个权限码后，店长自动获得，无需改动店长配置；
6. 降级验证：停掉 Redis，接口仍返回正确结果（走查库降级路径），并产生告警；
7. JWT claims 结构未变，仍不含角色/权限；
8. 越店测试（数据范围）全部仍通过，权限改造未触碰 `store_id` 隔离；
9. `apps/desktop` 工作区保持干净（本方案明确不碰）。

---

## 11. 工作量估算与实施顺序

| 阶段 | 内容 | 估算 |
| --- | --- | --- |
| P0-1 | `0022` 迁移 + `PERMISSIONS` 常量 + seed 脚本 | 0.5 天 |
| P0-2 | 有效权限集计算模块 + Redis 客户端 + 缓存/降级 + 单测 | 1.5 天 |
| P0-3 | `loadPermissions` 并入 `authenticate` + `requirePermission` 上线（行为不变） | 0.5 天 |
| P0-4 | 批次 A/B/C 迁移 45 处调用点（每批含回归） | 1.5 天 |
| P0-5 | 批次 D 收尾 + 权限对齐测试重写 + 全量回归 | 1 天 |
| P0-6 | **附录 B 越权漏洞修复**（门店改价补 `menu:store:write` 门槛 + `writable` 改名 + 越权测试） | 0.5 天 |
| P1 | 前端配套（二期：permissions 下发 + 菜单切换 + 测试断言改写） | 1 天 |

**全期（P0+P1）合计约 6.5 天**，评审决定两期合并交付。P0 跑通即达成「权限可配置、改权限不等令牌过期」，P1 补齐菜单一致性闭环。

**实施顺序**：P0-1 → P0-2 → P0-3 → P0-4（A→B→C）→ P0-6（越权漏洞，作为新权限链路的首个验证战果）→ P0-5（收尾）→ P1（前端切换）→ 全量验收。决策 1/2/3 已定稿，无需再中途评审。

---

## 决策定稿（2026-12-19 评审）

| # | 决策点 | 结论 |
| --- | --- | --- |
| 1 | 缓存键 `rbac:eff:{version}:{role}` | ✅ 接受 |
| 2 | 店长并集用多继承边实现 | ✅ 接受 |
| 3 | 18 处硬编码是否有接口放开给店长 | ❌ **没有**——逐接口核对后全部保留超管（见附录 A）。用户预设「有接口该放开」经代码与设计口径核对后不成立，以核对结论为准 |
| 4 | 是否立即跟二期前端权限切换 | ✅ **立即跟**——P1 并入本期实施，不拆迭代 |

> 决策 4 确立后，前端 `routes.ts` 的 `meta.roles` → `meta.permissions` 切换、权限对齐测试第 2 层前端断言改写，与后端 P0-5 同批交付，**不再标注为"可选"**。

---

## 附录 A：18 处硬编码逐接口核对结论

核对方法：逐条读 `store.route.ts` 接口路径 + `store.service.ts` / `goods-option.service.ts` 的 service 职责 + 《组织与权限设计》7 节「业务 ≠ 系统配置」边界。

| 接口组 | 处数 | 业务归属 | 该放开给店长？ | 判定依据 |
| --- | --- | --- | --- | --- |
| `POST /org-units`、`PATCH /org-units/:id` | 2 | 组织架构（总部） | 否 | 系统级配置，组织设计 7 节归超管 |
| `POST/PATCH/DELETE /categories` | 3 | 品牌分类树 | 否 | 总部商品中心定义，全店共享 |
| `POST/PATCH /goods` | 2 | 品牌商品库 SPU | 否 | 总部统一维护，门店只消费 |
| `GET/PUT /goods/:id/scopes` | 2 | 分发范围 | 否 | 放开＝店长自己给自己授权，破坏总部管控 |
| `POST/PATCH/DELETE /goods/:goodsId/skus`、`/skus/:id` | 3 | 品牌层 SKU 规格 | 否 | SKU 是品牌定义；门店改的是 `store_goods.price`，不是 SKU |
| `POST/PATCH/DELETE /option-groups`、`/options` | 6 | 品牌层选项组/选项 | 否 | 同上，品牌层定制项 |
| **合计** | **18** | 全部总部配置态 | **全部保留超管** | 映射到 `store:config:write`，仅授 SUPER_ADMIN |

**为何店长不需要这些**：店长的经营动作是「本店菜品改价 / 上下架」，对应 `store.route.ts:92-95` 的 `POST/PATCH /stores/:storeId/goods`，走 `store_goods` 表（门店维度），且 `updateStoreGoods` 已用 `assertStoreInScope` + 价格范围校验兜底。这条链路本来就对门店职能线开放——问题不是"没放开"，而是"放太开"（见附录 B）。

---

## 附录 B：审视发现的越权漏洞（独立于 RBAC 改造，建议一并修）

**现象**：`resolveStoreScope()`（`store.scope.ts:54-58`）对**所有门店职能线角色（店长/经理/厨师长/副厨师长/员工）**一律返回 `writable: true`，不区分具体角色。而「门店菜品改价/上下架」（`updateStoreGoods`、`addStoreGoods`）只调 `requireWritable(scope) + assertStoreInScope(scope, storeId)`，没有任何 `requireRoles` 门槛。

**后果**：普通员工（STAFF）和经理（MANAGER）都能改本店菜品价格和上下架——这**违反《组织与权限设计》第 5 节权限矩阵**：

| 功能 | 店长 | 经理 | 厨师长 | 副厨师长 | 员工 |
| --- | --- | --- | --- | --- | --- |
| 菜单上下架 | ✓ | — | ✓ | ✓ | — |

**根因**：`writable` 字段本意是「数据范围是否可写」（区分总部只读财务），却被当作「功能权限是否可写」使用。**这正是 RBAC 改造要解决的"权限 vs 数据范围混淆"的活样本**。

**修复建议**（纳入批次 A 后追加，独立 commit）：

1. 把 `store.route.ts:94-95` 的 `addStoreGoods` / `updateStoreGoods` 挂上 `requirePermission(PERMISSIONS.MENU_STORE_WRITE)`；
2. 权限码 `menu:store:write` 的 seed 角色集合 = `[STORE_MANAGER, HEAD_CHEF, DEPUTY_HEAD_CHEF, SUPER_ADMIN]`（严格对齐矩阵，不含 MANAGER / STAFF）；
3. `resolveStoreScope().writable` 重命名为 `dataScopeWritable`，从命名上杜绝被误用为功能权限；
4. 补越权测试：员工/经理调改价接口应 403，店长/厨师长/副厨师长 200。

> 这个漏洞的存在，恰恰印证了方案第 1 节的判断——"权限判断散落三层且语义混淆"不只是维护性问题，已经产生了真实的越权。建议把它作为 RBAC 改造的**首个验证战果**：改完后员工改价被拦，直接证明新权限链路生效。
