/**
 * RBAC 有效权限集服务：配置时算好、请求时查表。
 *
 * 职责：
 * 1. computeEffectivePermissions —— 递归展开角色继承，算出有效权限集（防环）；
 * 2. loadPermissions —— 请求链路入口：查缓存/查库 → 合并多角色 → Set；
 * 3. seedRbacConfig —— 把 shared 里的默认配置幂等写入两张表；
 * 4. invalidateRbac —— 配置变更后递增全局版本号，全量失效。
 *
 * 缓存分层：进程内 Map（L1）→ Redis（L2，键带版本号）→ 查库（L3 降级）。
 * Redis 不可用时自动降级到 L1+L3，保证"慢但正确"，绝不 fail-open。
 */
import {
  ALL_PERMISSIONS,
  ALL_ROLE_CODES,
  ERROR_CODES,
  ROLE_DIRECT_PERMISSIONS,
  ROLE_INHERITS,
  applyPermissionOverrides,
  effectivePermissionsOf,
  type EmployeePermissionException,
  type OrgUnitType,
  type PermissionCode,
  type RoleCode,
  type ScopePreview,
  type ScopePreviewQuery,
} from "@restaurant/shared";
import { eq } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { cacheGet, cacheIncr, cacheSet } from "../../infra/cache/redis.client.js";
import { getContext } from "../../core/context/als.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { recordOperationLog } from "../operation-log/operation-log.recorder.js";
import { orgUnitRepo, storeRepo } from "../store/store.repo.js";
import { computeStoreScope } from "../store/store.scope.js";
import { roleInherits, rolePermissions } from "./rbac.table.js";

const VERSION_KEY = "rbac:version";
const EFF_PREFIX = "rbac:eff:";
const CACHE_TTL = 3600; // 1 小时；版本号递增后旧键自然淘汰

/** L1 进程内缓存：role → { version, permissions }。版本号变化即失效。 */
const localCache = new Map<RoleCode, { version: string; permissions: Set<string> }>();
/** 本地版本号（Redis 不可用时的降级版本号）。 */
let localVersion = "0";

/**
 * 递归计算单个角色的有效权限集：直接授权 ∪ 所有父角色权限。
 * 带 visited 防环——配置异常成环时不死循环，只跳过已访问节点。
 */
export function computeEffectivePermissions(
  role: RoleCode,
  direct: Map<RoleCode, Set<string>>,
  inherits: Map<RoleCode, RoleCode[]>,
): Set<string> {
  const result = new Set<string>();
  const visit = (r: RoleCode, seen: Set<RoleCode>): void => {
    if (seen.has(r)) return;
    seen.add(r);
    for (const p of direct.get(r) ?? []) result.add(p);
    for (const parent of inherits.get(r) ?? []) visit(parent, seen);
  };
  visit(role, new Set<RoleCode>());
  return result;
}

/** 从数据库读取全部配置，构建 direct / inherits 两张内存图。 */
async function loadConfigFromDb(): Promise<{
  direct: Map<RoleCode, Set<string>>;
  inherits: Map<RoleCode, RoleCode[]>;
}> {
  const [permRows, inheritRows] = await Promise.all([
    db.select().from(rolePermissions),
    db.select().from(roleInherits),
  ]);
  const direct = new Map<RoleCode, Set<string>>();
  const inherits = new Map<RoleCode, RoleCode[]>();
  for (const row of permRows) {
    const role = row.role as RoleCode;
    if (!direct.has(role)) direct.set(role, new Set());
    direct.get(role)!.add(row.permission);
  }
  for (const row of inheritRows) {
    const child = row.child as RoleCode;
    if (!inherits.has(child)) inherits.set(child, []);
    inherits.get(child)!.push(row.parent as RoleCode);
  }
  return { direct, inherits };
}

/** 读取当前全局版本号：优先 Redis，降级用本地版本号。 */
async function currentVersion(): Promise<string> {
  const remote = await cacheGet(VERSION_KEY);
  return remote ?? localVersion;
}

/**
 * 取单个角色的有效权限集（带三级缓存）。
 * 缓存键 rbac:eff:{version}:{role} —— 版本号递增即全量逻辑失效，无需 SCAN 删键。
 */
async function effectiveFor(role: RoleCode, version: string): Promise<Set<string>> {
  // L1 进程内
  const local = localCache.get(role);
  if (local && local.version === version) return local.permissions;

  // L2 Redis
  const remote = await cacheGet(`${EFF_PREFIX}${version}:${role}`);
  if (remote) {
    const permissions = new Set<string>(JSON.parse(remote) as string[]);
    localCache.set(role, { version, permissions });
    return permissions;
  }

  // L3 查库计算（Redis 不可用或缓存未命中）
  const { direct, inherits } = await loadConfigFromDb();
  const permissions = computeEffectivePermissions(role, direct, inherits);
  localCache.set(role, { version, permissions });
  await cacheSet(`${EFF_PREFIX}${version}:${role}`, JSON.stringify([...permissions]), CACHE_TTL);
  return permissions;
}

/** 账号级权限例外（存于员工档案，随员工行读取，不进角色缓存） */
export interface PermissionOverrides {
  grants?: readonly string[];
  revokes?: readonly string[];
}

/**
 * 请求链路入口：把用户的多个角色合并成一个权限集合（取并集），再叠加账号级例外。
 *
 * 分层：角色基线走三级缓存；例外每次按员工行现算（O(k)），
 * 因此「改某个人的权限」不需要失效任何缓存，也不需要等令牌过期——下一次请求即生效。
 */
export async function loadPermissions(
  roles: RoleCode[],
  overrides?: PermissionOverrides,
): Promise<Set<string>> {
  const version = await currentVersion();
  const merged = new Set<string>();
  await Promise.all(
    roles.map(async (role) => {
      const perms = await effectiveFor(role, version);
      for (const p of perms) merged.add(p);
    }),
  );
  const grants = overrides?.grants ?? [];
  const revokes = overrides?.revokes ?? [];
  if (grants.length === 0 && revokes.length === 0) return merged;
  return applyPermissionOverrides(merged, grants, revokes);
}

/** 角色基线并集（不含任何账号例外）：建号时预览「仅按角色能做什么」 */
export async function rolePermissionsForRoles(roles: RoleCode[]): Promise<string[]> {
  return [...(await loadPermissions(roles))].sort();
}

/** 角色基线 + 例外试算：保存前预览真实生效集合，与鉴权同一函数 */
export async function previewPermissions(
  roles: RoleCode[],
  overrides?: PermissionOverrides,
): Promise<string[]> {
  return [...(await loadPermissions(roles, overrides))].sort();
}

/** 带账号级权限例外的账号清单（权限配置页总览） */
export async function listPermissionExceptions(): Promise<EmployeePermissionException[]> {
  const rows = await employeeRepo.listWithPermissionOverrides();
  return rows.map((row) => ({
    id: row.id,
    employeeNo: row.employeeNo,
    name: row.name,
    roles: row.roles as RoleCode[],
    status: row.status as EmployeePermissionException["status"],
    grants: (row.permissionGrants ?? []) as PermissionCode[],
    revokes: (row.permissionRevokes ?? []) as PermissionCode[],
  }));
}

/** 配置变更后调用：递增全局版本号 + 清 L1，实现全量失效。 */
export async function invalidateRbac(): Promise<void> {
  const next = await cacheIncr(VERSION_KEY);
  localVersion = next !== null ? String(next) : String(Number(localVersion) + 1);
  localCache.clear();
}

/**
 * 幂等写入 shared 默认配置到两张表（seed 用）。
 * ON CONFLICT DO NOTHING：不覆盖管理员在配置表里做过的调整。
 */
export async function seedRbacConfig(): Promise<{ permissions: number; inherits: number }> {
  let permissions = 0;
  let inherits = 0;
  for (const role of ALL_ROLE_CODES) {
    for (const permission of ROLE_DIRECT_PERMISSIONS[role]) {
      const inserted = await db
        .insert(rolePermissions)
        .values({ role, permission })
        .onConflictDoNothing()
        .returning({ role: rolePermissions.role });
      permissions += inserted.length;
    }
    for (const parent of ROLE_INHERITS[role]) {
      const inserted = await db
        .insert(roleInherits)
        .values({ child: role, parent })
        .onConflictDoNothing()
        .returning({ child: roleInherits.child });
      inherits += inserted.length;
    }
  }
  // 无条件失效缓存：种子只做「缺什么补什么」，但权限码是会随版本新增的。
  // 只在「本次插入行数 > 0」时 bump 版本号会出现这个坑：某次运行把权限行补进去了，
  // 但版本号因为各种原因没前进（或前进后被同一个数字复用），Redis 里旧版本的权限集
  // （不含新权限码）就会一直命中，表现为「数据库里明明授了权、接口还是 403」。
  // 启动时多一次 INCR 的代价可以忽略，换来的是永不出现这种查半天的权限漂移。
  await invalidateRbac();
  return { permissions, inherits };
}

/**
 * 静态基线（不查库）：直接按 shared 配置算有效权限。
 * 供测试断言与文档对齐使用——运行时一律走 loadPermissions（DB + 缓存）。
 */
export function staticEffective(role: RoleCode): Set<PermissionCode> {
  return effectivePermissionsOf(role);
}

/** 清空 L1（测试隔离用）。 */
export function clearLocalCache(): void {
  localCache.clear();
}

// ---------- 配置读取与写入（超管配置界面使用；写入后立即失效缓存） ----------

/**
 * 权限配置变更写审计（总部级动作，故 storeId = null）。
 * 失败只告警不回滚：配置写入已提交，审计是旁路，不能因为日志失败让管理员以为没保存成功。
 */
async function logRbacChange(
  action: "SET_PERMISSIONS" | "SET_INHERITS" | "RESET",
  detail: { role?: RoleCode; before?: unknown; after?: unknown },
): Promise<void> {
  try {
    const userId = getContext().userId;
    if (!userId) return;
    const operator = await employeeRepo.findById(userId);
    if (!operator) return;
    await recordOperationLog({
      storeId: null,
      action: "RBAC_CONFIG_CHANGE",
      targetType: "RBAC",
      targetId: detail.role ?? "GLOBAL",
      targetLabel: detail.role ? `角色 ${detail.role} 权限` : "RBAC 全局配置",
      before: detail.before ?? null,
      after: { ...(detail.after ?? {}), change: action },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
  } catch (err) {
    pinoLogger.warn({ err }, "rbac change audit log failed; config change kept");
  }
}

/** 读取当前运行时配置（两张表原样 + 版本号），供管理端展示 "正在生效的配置"。 */
export async function getRbacConfig(): Promise<{
  direct: Record<string, string[]>;
  inherits: Record<string, RoleCode[]>;
  version: string;
}> {
  const { direct, inherits } = await loadConfigFromDb();
  const directOut: Record<string, string[]> = {};
  for (const role of ALL_ROLE_CODES) {
    directOut[role] = [...(direct.get(role) ?? new Set<string>())].sort();
  }
  const inheritsOut: Record<string, RoleCode[]> = {};
  for (const role of ALL_ROLE_CODES) {
    inheritsOut[role] = [...(inherits.get(role) ?? [])].sort();
  }
  return { direct: directOut, inherits: inheritsOut, version: await currentVersion() };
}

/**
 * 覆盖式保存某角色的直接授权。
 * 校验：权限码必须在 ALL_PERMISSIONS 内（防拼写脏数据进入鉴权配置）。
 * 写后递增版本号，全量逻辑失效（下一个请求即读到生效配置）。
 */
export async function setRolePermissions(
  role: RoleCode,
  permissions: readonly string[],
): Promise<{ role: RoleCode; permissions: string[]; count: number }> {
  const before = (await getRbacConfig()).direct[role] ?? [];
  const allowed = new Set<string>(Object.values(ALL_PERMISSIONS));
  const clean = [...new Set(permissions)].filter((p) => allowed.has(p));
  const rejected = permissions.filter((p) => !allowed.has(p));
  if (rejected.length > 0) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `存在无效权限码：${rejected.join(", ")}`,
      400,
    );
  }
  await db.transaction(async (tx) => {
    await tx.delete(rolePermissions).where(eq(rolePermissions.role, role));
    if (clean.length > 0) {
      await tx.insert(rolePermissions).values(clean.map((permission) => ({ role, permission })));
    }
  });
  await invalidateRbac();
  await logRbacChange("SET_PERMISSIONS", {
    role,
    before: { permissions: before },
    after: { permissions: clean.sort() },
  });
  return { role, permissions: clean.sort(), count: clean.length };
}

/**
 * 覆盖式保存某角色的继承父角色。
 * 校验：不能继承自己；加入后若形成环则拒绝（防死循环/循环继承）。
 * 注意：仅改继承边，直接授权不变。
 */
export async function setRoleInherits(
  role: RoleCode,
  parents: readonly RoleCode[],
): Promise<{ role: RoleCode; parents: RoleCode[] }> {
  const before = (await getRbacConfig()).inherits[role] ?? [];
  const cleanParents = [...new Set(parents)];
  if (cleanParents.includes(role)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `角色 ${role} 不能继承自己`, 400);
  }
  const { inherits } = await loadConfigFromDb();
  // 试算：把 role 的父角色替换为 cleanParents 后，检查 role 是否可达自己（成环）
  const next = new Map<RoleCode, RoleCode[]>(inherits);
  next.set(role, cleanParents);
  const reachesSelf = (from: RoleCode): boolean => {
    const seen = new Set<RoleCode>();
    const stack: RoleCode[] = [...(next.get(from) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === from) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      stack.push(...(next.get(cur) ?? []));
    }
    return false;
  };
  if (reachesSelf(role)) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      `继承边会形成环：角色 ${role} 无法继承这些父角色`,
      400,
    );
  }
  await db.transaction(async (tx) => {
    await tx.delete(roleInherits).where(eq(roleInherits.child, role));
    if (cleanParents.length > 0) {
      await tx.insert(roleInherits).values(cleanParents.map((parent) => ({ child: role, parent })));
    }
  });
  await invalidateRbac();
  await logRbacChange("SET_INHERITS", {
    role,
    before: { parents: before },
    after: { parents: cleanParents.sort() },
  });
  return { role, parents: cleanParents.sort() };
}

/**
 * 恢复默认配置：把两张表重置为 shared 里的矩阵反推结果（ROLE_DIRECT_PERMISSIONS / ROLE_INHERITS）。
 * 返回恢复的条数，并失效缓存。
 */
export async function resetRbacConfig(): Promise<{ permissions: number; inherits: number }> {
  const before = await getRbacConfig();
  await db.transaction(async (tx) => {
    await tx.delete(rolePermissions);
    await tx.delete(roleInherits);
    for (const role of ALL_ROLE_CODES) {
      for (const permission of ROLE_DIRECT_PERMISSIONS[role]) {
        await tx.insert(rolePermissions).values({ role, permission });
      }
      for (const parent of ROLE_INHERITS[role]) {
        await tx.insert(roleInherits).values({ child: role, parent });
      }
    }
  });
  await invalidateRbac();
  await logRbacChange("RESET", {
    before: { direct: before.direct, inherits: before.inherits },
    after: { note: "已恢复默认配置（shared 矩阵反推）" },
  });
  let permissions = 0;
  for (const role of ALL_ROLE_CODES) permissions += ROLE_DIRECT_PERMISSIONS[role].length;
  let inherits = 0;
  for (const role of ALL_ROLE_CODES) inherits += ROLE_INHERITS[role].length;
  return { permissions, inherits };
}

/**
 * 可见门店预览：按「角色 + 归属」算出数据范围。
 * 与真实鉴权共用 computeStoreScope —— 配置页看到的门店列表就是该角色实际能访问的集合。
 */
export async function previewScope(query: ScopePreviewQuery): Promise<ScopePreview> {
  const scope = await computeStoreScope({
    roles: [query.role],
    storeId: query.storeId,
    orgUnitId: query.orgUnitId,
    scopeStoreIds: query.scopeStoreIds
      ? query.scopeStoreIds
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  });
  const stores = await storeRepo.listByIds(scope.storeIds);
  let anchor: ScopePreview["anchor"] = null;
  if (scope.anchor) {
    const unit = await orgUnitRepo.findById(scope.anchor.orgUnitId);
    if (unit) {
      anchor = {
        orgUnitId: unit.id,
        type: unit.type as OrgUnitType,
        name: unit.name,
      };
    }
  }
  return {
    role: query.role,
    anchor,
    stores: stores.map((s) => ({ id: s.id, name: s.name })),
    crossStore: scope.crossStore,
    dataScopeWritable: scope.dataScopeWritable,
  };
}
