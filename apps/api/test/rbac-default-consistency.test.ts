/**
 * 回归守卫：RBAC 默认矩阵（shared）与数据库实际授权（迁移 + seed 之后）必须逐行一致。
 *
 * 背景：默认授权写在 `packages/shared/src/constants/rbac.ts` 的 `buildDirectPermissions()`，
 * 但「收回权限」要靠手写迁移（0049 收超管排班、0051 收超管/财务考勤）；
 * `seedRbacConfig` 只做「缺什么补什么」的增量 INSERT，从不 DELETE。
 * —— 改了 shared 矩阵而忘了写 DELETE 迁移，老库与按 shared 新建的库就会永久分叉
 * （考勤权限一周内 0050 → 0051 改了两版就是明证）。
 *
 * 本用例断言：测试库（global-setup 已执行全部迁移 + seedRbacConfig）的
 * `role_permissions` / `role_inherits` 与 shared 声明完全相等：
 * - DB 多出的行 → 说明某次收回只改了 shared，漏了 DELETE 迁移；
 * - DB 缺少的行 → 说明 shared 新增了授权，但迁移/seed 未补齐。
 * 若命中，请补一条迁移（必要时同时改 seed），不要把断言放宽。
 */
import { describe, expect, it } from "vitest";
import {
  ALL_PERMISSIONS,
  ALL_ROLE_CODES,
  ROLE_DIRECT_PERMISSIONS,
  ROLE_INHERITS,
} from "@restaurant/shared";
import { pool } from "../src/infra/db/client.js";

function expectedPermissions(): Set<string> {
  const set = new Set<string>();
  for (const role of ALL_ROLE_CODES) {
    for (const permission of ROLE_DIRECT_PERMISSIONS[role]) set.add(`${role} -> ${permission}`);
  }
  return set;
}

function expectedInherits(): Set<string> {
  const set = new Set<string>();
  for (const role of ALL_ROLE_CODES) {
    for (const parent of ROLE_INHERITS[role]) set.add(`${role} <- ${parent}`);
  }
  return set;
}

function diff(actual: Set<string>, expected: Set<string>): { extra: string[]; missing: string[] } {
  return {
    extra: [...actual].filter((item) => !expected.has(item)).sort(),
    missing: [...expected].filter((item) => !actual.has(item)).sort(),
  };
}

describe("RBAC 默认矩阵与数据库一致性（迁移 + seed 之后）", () => {
  it("role_permissions 逐行等于 shared ROLE_DIRECT_PERMISSIONS（无多授、无漏授）", async () => {
    const rows = await pool.query<{ role: string; permission: string }>(
      "SELECT role, permission FROM role_permissions",
    );
    const actual = new Set(rows.rows.map((r) => `${r.role} -> ${r.permission}`));
    const { extra, missing } = diff(actual, expectedPermissions());
    expect(
      { extra, missing },
      [
        extra.length > 0
          ? `DB 多出的授权（shared 已收回但迁移没 DELETE）：\n  ${extra.join("\n  ")}`
          : "",
        missing.length > 0
          ? `DB 缺少的授权（shared 已授予但迁移 / seed 没补齐）：\n  ${missing.join("\n  ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    ).toEqual({ extra: [], missing: [] });
  });

  it("role_permissions 不含已废止/未登记的权限码", async () => {
    const rows = await pool.query<{ permission: string }>(
      "SELECT DISTINCT permission FROM role_permissions",
    );
    const known = new Set<string>(ALL_PERMISSIONS);
    const unknown = rows.rows.map((r) => r.permission).filter((p) => !known.has(p)).sort();
    expect(unknown, `DB 里存在 shared 未定义的权限码（应补迁移清理）：${unknown.join(", ")}`).toEqual(
      [],
    );
  });

  it("role_inherits 逐行等于 shared ROLE_INHERITS", async () => {
    const rows = await pool.query<{ child: string; parent: string }>(
      "SELECT child, parent FROM role_inherits",
    );
    const actual = new Set(rows.rows.map((r) => `${r.child} <- ${r.parent}`));
    expect(diff(actual, expectedInherits())).toEqual({ extra: [], missing: [] });
  });
});