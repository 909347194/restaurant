/**
 * 集成测试：桌台档案（店外配置 + 店内只读消费）。
 * 覆盖：增删改查、名称唯一、启停、越店 403、写门槛（超管+店长）、
 * 读不设静态门槛（门店各职能线可读本店，供 desktop 开台）、未登录 401。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { employeeRepo } from "../src/modules/employee/employee.repo.js";
import { hashPassword } from "../src/core/auth/password.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let seq = 0;
const tokenByRole = new Map<RoleCode, string>();
const employeeNoByRole = new Map<RoleCode, string>();

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}
/** 建员工并直接写库为已激活（跳过改密），拿到业务令牌。 */
async function newEmployee(role: RoleCode, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `139${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  // 工号须为 11 位纯数字：6 位时间戳 + 5 位序号
  const employeeNo = `${String(Date.now()).slice(-6)}${String(seq).padStart(5, "0")}`;
  await employeeRepo.insert({
    employeeNo,
    name: `桌台测试-${role}-${seq}`,
    phone,
    roles: [role],
    ...(storeId ? { storeId } : {}),
    hireDate: "2026-01-01",
    monthlySalary: "8000",
    passwordHash: await hashPassword("Active@123456"),
    mustChangePassword: false,
  });
  return login(employeeNo, "Active@123456");
}

let storeAId = "";
let storeBId = "";

async function newStore(code: string) {
  const hq = await seedHq();
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
    .send({ code, name: code, type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const res = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
    .send({ orgUnitId: unit.body.data.id });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE dining_tables, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const seeded = await seedSuperAdmin();
  employeeNoByRole.set(ROLE_CODES.SUPER_ADMIN, seeded.employeeNo);
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  tokenByRole.set(ROLE_CODES.SUPER_ADMIN, await login(seeded.employeeNo, SUPER_PASSWORD));

  storeAId = await newStore("DT_STORE_A");
  storeBId = await newStore("DT_STORE_B");

  // 店长/财务/员工/经理 均绑定到 A 店；经理与员工用于验证「读放行、写拒绝」
  tokenByRole.set(ROLE_CODES.STORE_MANAGER, await newEmployee(ROLE_CODES.STORE_MANAGER, storeAId));
  tokenByRole.set(ROLE_CODES.FINANCE, await newEmployee(ROLE_CODES.FINANCE));
  tokenByRole.set(ROLE_CODES.MANAGER, await newEmployee(ROLE_CODES.MANAGER, storeAId));
  tokenByRole.set(ROLE_CODES.STAFF, await newEmployee(ROLE_CODES.STAFF, storeAId));
});

describe("桌台档案：店外配置闭环", () => {
  let tableId = "";

  it("超管建桌台（含区域/容量/排序）", async () => {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
      .send({ name: "A01", zone: "大厅", capacity: 4, sortOrder: 1 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: "A01", zone: "大厅", capacity: 4, status: "ENABLED" });
    tableId = res.body.data.id;
  });

  it("同店同名 409", async () => {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
      .send({ name: "A01", capacity: 2 });
    expect(res.status).toBe(409);
  });

  it("不同店可同名", async () => {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeBId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
      .send({ name: "A01", capacity: 2 });
    expect(res.status).toBe(201);
  });

  it("店长改桌台（容量/状态/排序）", async () => {
    const res = await request(app)
      .patch(`/api/v1/store/tables/${tableId}`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!))
      .send({ capacity: 6, status: "DISABLED", sortOrder: 9 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ capacity: 6, status: "DISABLED", sortOrder: 9 });
  });

  it("列表按门店隔离", async () => {
    const a = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!));
    const b = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!));
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data.some((t: { name: string }) => t.name === "A01")).toBe(true);
    expect(b.body.data).toHaveLength(1);
  });

  it("删除桌台", async () => {
    const res = await request(app)
      .delete(`/api/v1/store/tables/${tableId}`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!));
    expect(res.status).toBe(200);
    const list = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!));
    expect(list.body.data.some((t: { id: string }) => t.id === tableId)).toBe(false);
  });
});

describe("桌台档案：权限与数据范围", () => {
  it("写门槛：财务/经理/员工 403，店长/超管放行", async () => {
    for (const role of [ROLE_CODES.FINANCE, ROLE_CODES.MANAGER, ROLE_CODES.STAFF]) {
      const res = await request(app)
        .post(`/api/v1/store/stores/${storeAId}/tables`)
        .set(auth(tokenByRole.get(role)!))
        .send({ name: `FORBIDDEN_${role}`, capacity: 2 });
      expect(res.status, `${role} 不应能配置桌台`).toBe(403);
    }
    const mgr = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!))
      .send({ name: "MGR_OK", capacity: 2 });
    expect(mgr.status).toBe(201);
  });

  it("读不设静态门槛：店员/经理可读本店桌台（desktop 开台依赖）", async () => {
    for (const role of [ROLE_CODES.STAFF, ROLE_CODES.MANAGER]) {
      const res = await request(app)
        .get(`/api/v1/store/stores/${storeAId}/tables`)
        .set(auth(tokenByRole.get(role)!));
      expect(res.status, `${role} 应能读本店桌台`).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    }
  });

  it("越店读/写 403", async () => {
    const read = await request(app)
      .get(`/api/v1/store/stores/${storeBId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.STAFF)!));
    expect(read.status).toBe(403);
    const write = await request(app)
      .post(`/api/v1/store/stores/${storeBId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.STORE_MANAGER)!))
      .send({ name: "CROSS_STORE", capacity: 2 });
    expect(write.status).toBe(403);
  });

  it("未登录 401", async () => {
    const res = await request(app).get(`/api/v1/store/stores/${storeAId}/tables`);
    expect(res.status).toBe(401);
  });

  it("入参校验：容量非法 400", async () => {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(tokenByRole.get(ROLE_CODES.SUPER_ADMIN)!))
      .send({ name: "BAD_CAP", capacity: 0 });
    expect(res.status).toBe(400);
  });
});
