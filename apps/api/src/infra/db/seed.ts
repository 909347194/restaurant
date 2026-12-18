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

const isMain = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url : false;
if (isMain) {
  try {
    const result = await seedSuperAdmin();
    if (result.created) {
      console.warn(
        `已创建初始超级管理员：工号 ${result.employeeNo}，初始密码见 SUPER_ADMIN_PASSWORD（默认 Admin@123456）`,
      );
    } else {
      console.warn(`已存在超级管理员：工号 ${result.employeeNo}，未重复创建`);
    }
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    const { pool } = await import("./client.js");
    await pool.end();
  }
}
