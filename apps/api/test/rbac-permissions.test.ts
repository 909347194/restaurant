/**
 * RBAC 动态权限集测试：
 * 1. 静态权限集与原矩阵严格等价（零行为漂移）；
 * 2. 店长多继承并集 / 副厨师长继承 / 防环；
 * 3. P0 越权修复：员工、经理不可改门店菜品价格（403），店长/厨师长/副厨师长可以（200）；
 * 4. 缓存失效：改配置递增版本号后新请求立即生效（不重启、不等令牌过期）；
 * 5. 无 Redis 降级：查库计算仍返回正确权限集。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ALL_ROLE_CODES,
  PAGE_ACCESS,
  PAGE_ACCESS_PERMISSION,
  POS_ACCESS,
  POS_ACCESS_PERMISSION,
  PERMISSIONS,
  ROLE_CODES,
  effectivePermissionsOf,
  isHqRole,
  type PermissionCode,
  type RoleCode,
} from "@restaurant/shared";
import { and, eq, inArray } from "drizzle-orm";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { rolePermissions } from "../src/modules/rbac/rbac.table.js";
import { db } from "../src/infra/db/client.js";
import { clearLocalCache, invalidateRbac, loadPermissions } from "../src/modules/rbac/rbac.service.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(
  employeeNo: string,
  password: string,
  client?: "web" | "desktop-cashier",
): Promise<string> {
  // client=desktop-cashier 模拟收银台桌面端登录会话（门店菜品写接口的来源硬拦认这个标记）
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

/** 建员工 → 首次登录改密 → 用新密码登录，拿到可访问业务接口的令牌。 */
async function newActiveEmployee(name: string, role: RoleCode, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `139${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
      ...(storeId && !isHqRole(role) ? { storeId } : {}),
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  // 桌面端会话（门店菜品写接口的来源硬拦要求 desktop-workbench 标记；本文件仍验证功能权限矩阵）
  return login(employeeNo, "Active@123456", "desktop-cashier");
}

let storeId = "";
let goodsId = "";
let storeGoodsId = "";
const tokenByRole = new Map<RoleCode, string>();

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "RBAC_STORE", name: "RBAC 测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const createdStore = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(createdStore.status).toBe(201);
  storeId = createdStore.body.data.id as string;

  // 建一个品牌商品 + 门店上架，供改价越权用例使用
  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "GOODS_RBAC",
      name: "RBAC 测试菜",
      category: "测试",
      guidePrice: 30,
      minPrice: 20,
      maxPrice: 50,
    });
  expect(goods.status).toBe(201);
  goodsId = goods.body.data.id as string;
  const added = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId });
  expect(added.status).toBe(201);
  storeGoodsId = added.body.data.id as string;

  for (const role of ALL_ROLE_CODES as RoleCode[]) {
    tokenByRole.set(role, await newActiveEmployee(`RBAC-${role}`, role, storeId));
  }
});

describe("RBAC 有效权限集", () => {
  it("矩阵内每个 key 的放行角色 ⇔ 拥有对应权限码（零漂移）", () => {
    const eff = new Map(
      (ALL_ROLE_CODES as RoleCode[]).map((r) => [r, effectivePermissionsOf(r)]),
    );
    for (const key of Object.keys(PAGE_ACCESS_PERMISSION) as (keyof typeof PAGE_ACCESS_PERMISSION)[]) {
      const permission = PAGE_ACCESS_PERMISSION[key] as PermissionCode;
      const allowed = new Set(PAGE_ACCESS[key]);
      for (const role of ALL_ROLE_CODES as RoleCode[]) {
        expect(
          eff.get(role)!.has(permission),
          `${key}/${permission}: ${role} 应与矩阵一致`,
        ).toBe(allowed.has(role));
      }
    }
    for (const key of Object.keys(POS_ACCESS_PERMISSION) as (keyof typeof POS_ACCESS_PERMISSION)[]) {
      const permission = POS_ACCESS_PERMISSION[key] as PermissionCode;
      const allowed = new Set(POS_ACCESS[key]);
      for (const role of ALL_ROLE_CODES as RoleCode[]) {
        expect(
          eff.get(role)!.has(permission),
          `${key}/${permission}: ${role} 应与矩阵一致`,
        ).toBe(allowed.has(role));
      }
    }
  });

  it("店长合并所有门店角色权限；副厨师长继承厨师长", () => {
    const headChef = effectivePermissionsOf(ROLE_CODES.HEAD_CHEF);
    const deputy = effectivePermissionsOf(ROLE_CODES.DEPUTY_HEAD_CHEF);
    const manager = effectivePermissionsOf(ROLE_CODES.MANAGER);
    const storeManager = effectivePermissionsOf(ROLE_CODES.STORE_MANAGER);
    // 副厨师长 ⊇ 厨师长
    for (const p of headChef) expect(deputy.has(p), `副厨师长应继承 ${p}`).toBe(true);
    // 店长 ⊇ 经理 ∪ 厨师长 ∪ 副厨师长
    for (const p of manager) expect(storeManager.has(p), `店长应含经理权限 ${p}`).toBe(true);
    for (const p of headChef) expect(storeManager.has(p), `店长应含厨师长权限 ${p}`).toBe(true);
    // 店长有独有经营特权（超管配置外的 menu:store:write 由并集获得）
    expect(storeManager.has(PERMISSIONS.MENU_STORE_WRITE)).toBe(true);
  });

  it("无 Redis 环境降级：loadPermissions 仍能查库返回正确权限集", async () => {
    clearLocalCache();
    const perms = await loadPermissions([ROLE_CODES.STORE_MANAGER]);
    expect(perms.has(PERMISSIONS.STOCK_PURCHASE_WRITE)).toBe(true);
    expect(perms.has(PERMISSIONS.EMPLOYEE_MANAGE)).toBe(false);
  });

  it("考勤复核与采购盘点已下放给经理/厨师长（副厨师长继承）；退款与日结仍只属超管+店长", () => {
    for (const role of [
      ROLE_CODES.MANAGER,
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.DEPUTY_HEAD_CHEF,
    ] as RoleCode[]) {
      const perms = effectivePermissionsOf(role);
      expect(perms.has(PERMISSIONS.ATTENDANCE_MANAGE), `${role} 应有考勤管理`).toBe(true);
      expect(perms.has(PERMISSIONS.STOCK_PURCHASE_READ), `${role} 应能读采购单`).toBe(true);
      expect(perms.has(PERMISSIONS.STOCK_PURCHASE_WRITE), `${role} 应能采购建单/审核`).toBe(true);
      expect(perms.has(PERMISSIONS.STOCK_ADJUST_WRITE), `${role} 应能盘点调整`).toBe(true);
      // 资金敏感动作不下放：退款/免单、日结锁定/反结仍只属超管 + 店长
      expect(perms.has(PERMISSIONS.POS_REFUND_WRITE), `${role} 不应有退款免单`).toBe(false);
      expect(perms.has(PERMISSIONS.POS_DAILY_WRITE), `${role} 不应有日结写`).toBe(false);
      expect(perms.has(PERMISSIONS.SETTLEMENT_LOCK), `${role} 不应有日结锁定`).toBe(false);
    }
    for (const role of [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER] as RoleCode[]) {
      const perms = effectivePermissionsOf(role);
      expect(perms.has(PERMISSIONS.POS_REFUND_WRITE)).toBe(true);
      expect(perms.has(PERMISSIONS.POS_DAILY_WRITE)).toBe(true);
      expect(perms.has(PERMISSIONS.SETTLEMENT_LOCK)).toBe(true);
    }
    // 员工与财务不因下放获得考勤管理/库存写权限（财务仍只读采购与台账）
    const staff = effectivePermissionsOf(ROLE_CODES.STAFF);
    expect(staff.has(PERMISSIONS.ATTENDANCE_MANAGE)).toBe(false);
    expect(staff.has(PERMISSIONS.STOCK_PURCHASE_WRITE)).toBe(false);
    expect(staff.has(PERMISSIONS.STOCK_ADJUST_WRITE)).toBe(false);
    const finance = effectivePermissionsOf(ROLE_CODES.FINANCE);
    expect(finance.has(PERMISSIONS.ATTENDANCE_MANAGE)).toBe(false);
    expect(finance.has(PERMISSIONS.STOCK_PURCHASE_WRITE)).toBe(false);
    expect(finance.has(PERMISSIONS.STOCK_ADJUST_WRITE)).toBe(false);
    expect(finance.has(PERMISSIONS.STOCK_PURCHASE_READ)).toBe(true);
  });
});

describe("P0 越权修复：门店菜品改价功能权限", () => {
  const patchPrice = (token: string) =>
    request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsId}`)
      .set(auth(token))
      .send({ price: 35 });

  it("员工改价被拒 403", async () => {
    const res = await patchPrice(tokenByRole.get(ROLE_CODES.STAFF)!);
    expect(res.status).toBe(403);
  });

  it("经理改价被拒 403", async () => {
    const res = await patchPrice(tokenByRole.get(ROLE_CODES.MANAGER)!);
    expect(res.status).toBe(403);
  });

  it("厨师长改价放行 200", async () => {
    const res = await patchPrice(tokenByRole.get(ROLE_CODES.HEAD_CHEF)!);
    expect(res.status).toBe(200);
  });

  it("副厨师长改价放行 200", async () => {
    const res = await patchPrice(tokenByRole.get(ROLE_CODES.DEPUTY_HEAD_CHEF)!);
    expect(res.status).toBe(200);
  });

  it("店长改价放行 200", async () => {
    const res = await patchPrice(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!);
    expect(res.status).toBe(200);
  });

  it("财务改价被拒 403（功能权限与数据范围分离）", async () => {
    const res = await patchPrice(tokenByRole.get(ROLE_CODES.FINANCE)!);
    expect(res.status).toBe(403);
  });
});

describe("缓存失效：改配置立即生效", () => {
  it("撤销员工权限后，下一次请求立即 403（不重启、不等令牌过期）", async () => {
    // 给 STAFF 临时授予 menu:store:write，验证放行
    await db.insert(rolePermissions).values([
      { role: ROLE_CODES.STAFF, permission: PERMISSIONS.MENU_STORE_WRITE },
      { role: ROLE_CODES.STAFF, permission: PERMISSIONS.MENU_PRICE_WRITE },
    ]);
    clearLocalCache();
    await invalidateRbac();
    clearLocalCache();

    const allowed = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsId}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!))
      .send({ price: 36 });
    expect(allowed.status).toBe(200);

    // 撤销权限 + 再次失效
    await db
      .delete(rolePermissions)
      .where(
        and(
          eq(rolePermissions.role, ROLE_CODES.STAFF),
          inArray(rolePermissions.permission, [
            PERMISSIONS.MENU_STORE_WRITE,
            PERMISSIONS.MENU_PRICE_WRITE,
          ]),
        ),
      );
    await invalidateRbac();
    clearLocalCache();

    const denied = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsId}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!))
      .send({ price: 37 });
    expect(denied.status).toBe(403);
  });
});
