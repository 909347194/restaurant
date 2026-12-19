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
  ALL_ROLE_CODES,
  ROLE_DIRECT_PERMISSIONS,
  ROLE_INHERITS,
  effectivePermissionsOf,
  type PermissionCode,
  type RoleCode,
} from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { cacheGet, cacheIncr, cacheSet } from "../../infra/cache/redis.client.js";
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

/**
 * 请求链路入口：把用户的多个角色合并成一个权限集合（取并集）。
 * 由 authenticate 调用后写入 ctx.permissions。
 */
export async function loadPermissions(roles: RoleCode[]): Promise<Set<string>> {
  const version = await currentVersion();
  const merged = new Set<string>();
  await Promise.all(
    roles.map(async (role) => {
      const perms = await effectiveFor(role, version);
      for (const p of perms) merged.add(p);
    }),
  );
  return merged;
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
  if (permissions + inherits > 0) await invalidateRbac();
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
