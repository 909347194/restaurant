/**
 * 种子数据：首次启动创建初始超级管理员（工号取序列首个 10000000001）。
 * 用法：pnpm --filter @restaurant/api db:seed
 * 初始密码来自 env.SUPER_ADMIN_PASSWORD（默认 Admin@123456），首次登录后强制修改。
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { env } from "../../core/config/env.js";
import { hashPassword } from "../../core/auth/password.js";
import { employeeRepo } from "../../modules/employee/employee.repo.js";
import { orgUnitRepo } from "../../modules/store/store.repo.js";
import { seedRbacConfig } from "../../modules/rbac/rbac.service.js";
import { HQ_UNIT_CODE } from "@restaurant/shared";

/** 种子：创建唯一的总部根节点（组织树根），并写自身闭包 (HQ,HQ,0) */
export async function seedHq(): Promise<{ id: string; created: boolean }> {
  const existing = await orgUnitRepo.findByCode(HQ_UNIT_CODE);
  if (existing) return { id: existing.id, created: false };
  const row = await orgUnitRepo.insert({
    code: HQ_UNIT_CODE,
    name: "总部",
    type: "HQ",
    parentId: null,
    sortOrder: 0,
    status: "ACTIVE",
  });
  await orgUnitRepo.insertClosureForNewNode(row.id, null);
  return { id: row.id, created: true };
}

export async function seedSuperAdmin(): Promise<{ employeeNo: string; created: boolean }> {
  const existing = await employeeRepo.findFirstByRole("SUPER_ADMIN");
  if (existing) return { employeeNo: existing.employeeNo, created: false };

  const employeeNo = await employeeRepo.nextEmployeeNo();
  const passwordHash = await hashPassword(env.SUPER_ADMIN_PASSWORD);
  await employeeRepo.insert({
    employeeNo,
    name: "超级管理员",
    phone: "13800000000",
    passwordHash,
    gender: "UNKNOWN",
    roles: ["SUPER_ADMIN"],
    storeId: null,
    hireDate: new Date().toISOString().slice(0, 10),
    monthlySalary: "0",
    status: "ACTIVE",
    mustChangePassword: true,
    createdBy: null,
  });
  return { employeeNo, created: true };
}

const isMain = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  : false;
if (isMain) {
  try {
    const hq = await seedHq();
    if (hq.created) console.warn("已创建总部根节点（组织树根）");
    const result = await seedSuperAdmin();
    if (result.created) {
      console.warn(
        `已创建初始超级管理员：工号 ${result.employeeNo}，初始密码见 SUPER_ADMIN_PASSWORD（默认 Admin@123456）`,
      );
    } else {
      console.warn(`已存在超级管理员：工号 ${result.employeeNo}，未重复创建`);
    }
    const rbac = await seedRbacConfig();
    console.warn(`RBAC 配置：新增直接授权 ${rbac.permissions} 条、继承边 ${rbac.inherits} 条`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    const { pool } = await import("./client.js");
    await pool.end();
    // seedRbacConfig 会用到 Redis 客户端等长连接，不显式退出的话事件循环不会结束（脚本会挂住）
    process.exit(process.exitCode ?? 0);
  }
}
