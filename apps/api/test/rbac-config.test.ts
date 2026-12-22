/**
 * RBAC 权限配置写接口测试：
 * 1. 仅超管可读写配置（store:config:write）；
 * 2. 改权限后下一个请求立即生效（经缓存版本号失效）；
 * 3. 权限码校验（无效码 400）；
 * 4. 继承边：保存后父角色权限立即被继承；成环/自继承 400；
 * 5. 恢复默认：回到 shared 矩阵反推的默认配置。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PERMISSIONS,
  ROLE_CODES,
  effectivePermissionsOf,
  type RoleCode,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let staffToken = "";
let storeId = "";
let storeGoodsId = "";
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

async function newActiveEmployee(name: string, role: RoleCode, sid?: string): Promise<string> {
  seq += 1;
  const phone = `139${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
      ...(sid ? { storeId: sid } : {}),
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
  // 桌面端会话（store_menu 写接口的来源硬拦要求 desktop-workbench 标记；权限判定仍按角色/权限码）
  return login(employeeNo, "Active@123456", "desktop-cashier");
}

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
    .send({ code: "RCFG_STORE", name: "权限配置测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const createdStore = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(createdStore.status).toBe(201);
  storeId = createdStore.body.data.id as string;

  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "RCFG_GOODS",
      name: "配置测试菜",
      category: "测试",
      guidePrice: 30,
      minPrice: 20,
      maxPrice: 50,
    });
  expect(goods.status).toBe(201);
  const added = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goods.body.data.id });
  expect(added.status).toBe(201);
  storeGoodsId = added.body.data.id as string;

  staffToken = await newActiveEmployee("配置测试员工", ROLE_CODES.STAFF, storeId);
});

describe("RBAC 配置接口：权限与校验", () => {
  it("非超管（员工）读配置 403", async () => {
    const res = await request(app).get("/api/v1/rbac/config").set(auth(staffToken));
    expect(res.status).toBe(403);
  });

  it("非超管（员工）改配置 403", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/permissions`)
      .set(auth(staffToken))
      .send({ permissions: [PERMISSIONS.EMPLOYEE_MANAGE] });
    expect(res.status).toBe(403);
  });

  it("超管读配置：返回 7 个角色 + 版本号", async () => {
    const res = await request(app).get("/api/v1/rbac/config").set(auth(superToken));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data.direct)).toHaveLength(7);
    expect(Object.keys(res.body.data.inherits)).toHaveLength(7);
    expect(typeof res.body.data.version).toBe("string");
  });

  it("写入无效权限码 400", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/permissions`)
      .set(auth(superToken))
      .send({ permissions: ["not:a:real:permission"] });
    expect(res.status).toBe(400);
  });

  it("未知角色 400", async () => {
    const res = await request(app)
      .put("/api/v1/rbac/roles/NOT_A_ROLE/permissions")
      .set(auth(superToken))
      .send({ permissions: [] });
    expect(res.status).toBe(400);
  });
});

describe("RBAC 配置接口：改权限立即生效", () => {
  it("给员工授予 menu:price:write 后改价放行 200；撤销后立即 403", async () => {
    // 基线：员工改价 403
    const before = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsId}`)
      .set(auth(staffToken))
      .send({ price: 35 });
    expect(before.status).toBe(403);

    // 通过配置接口授权
    const granted = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/permissions`)
      .set(auth(superToken))
      .send({
        permissions: [
          ...effectivePermissionsOf(ROLE_CODES.STAFF),
          PERMISSIONS.MENU_STORE_WRITE,
          PERMISSIONS.MENU_PRICE_WRITE,
        ],
      });
    expect(granted.status).toBe(200);
    expect(granted.body.data.permissions).toContain(PERMISSIONS.MENU_PRICE_WRITE);

    const allowed = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsId}`)
      .set(auth(staffToken))
      .send({ price: 36 });
    expect(allowed.status).toBe(200);

    // 恢复默认（撤销临时授权）
    const reset = await request(app).post("/api/v1/rbac/reset").set(auth(superToken));
    expect(reset.status).toBe(200);

    const denied = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${storeGoodsId}`)
      .set(auth(staffToken))
      .send({ price: 37 });
    expect(denied.status).toBe(403);
  });
});

describe("RBAC 配置接口：继承边", () => {
  it("自继承 400", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/inherits`)
      .set(auth(superToken))
      .send({ parents: [ROLE_CODES.STAFF] });
    expect(res.status).toBe(400);
  });

  it("成环继承 400（员工←经理←员工：经理默认继承员工）", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/inherits`)
      .set(auth(superToken))
      .send({ parents: [ROLE_CODES.MANAGER] });
    expect(res.status).toBe(400);
  });

  it("成环继承 400（员工←厨师长←员工）", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/inherits`)
      .set(auth(superToken))
      .send({ parents: [ROLE_CODES.HEAD_CHEF] });
    expect(res.status).toBe(400);
  });

  it("合法继承边保存后立即生效：副厨师长继承经理", async () => {
    // 经理默认继承员工；副厨师长默认继承厨师长→员工。给副厨师长再加经理父边合法（经理无路径回到副厨师长）。
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.DEPUTY_HEAD_CHEF}/inherits`)
      .set(auth(superToken))
      .send({ parents: [ROLE_CODES.HEAD_CHEF, ROLE_CODES.MANAGER] });
    expect(res.status).toBe(200);
    expect(res.body.data.parents).toEqual([ROLE_CODES.HEAD_CHEF, ROLE_CODES.MANAGER]);

    const cfg = await request(app).get("/api/v1/rbac/config").set(auth(superToken));
    expect(cfg.status).toBe(200);
    expect(cfg.body.data.inherits[ROLE_CODES.DEPUTY_HEAD_CHEF]).toEqual([
      ROLE_CODES.HEAD_CHEF,
      ROLE_CODES.MANAGER,
    ]);

    // 恢复默认
    const reset = await request(app).post("/api/v1/rbac/reset").set(auth(superToken));
    expect(reset.status).toBe(200);
    const after = await request(app).get("/api/v1/rbac/config").set(auth(superToken));
    expect(after.body.data.inherits[ROLE_CODES.DEPUTY_HEAD_CHEF]).toEqual([ROLE_CODES.HEAD_CHEF]);
  });
});

afterAll(async () => {
  // 结束后确保配置回到默认（其它测试文件可能复用同一个库）
  await request(app).post("/api/v1/rbac/reset").set(auth(superToken));
});
