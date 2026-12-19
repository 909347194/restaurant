/**
 * 集成测试：薪资核算（权限 / 在职筛选 / 门店汇总 / 敏感字段不外泄）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type PayrollReport } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";

let superToken = "";
let financeToken = "";
let chefToken = "";
let storeAId = "";
let storeBId = "";

function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newEmployee(input: {
  name: string; roles: string[]; storeId?: string; salary: number;
  initialPassword: string; newPassword: string;
}): Promise<{ no: string; id: string }> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 10)}${Math.floor(Math.random() * 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name: input.name, phone, roles: input.roles,
    ...(input.storeId ? { storeId: input.storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: input.salary,
    bankCardNo: "6222021234567890123",
    initialPassword: input.initialPassword,
  });
  expect(created.status).toBe(201);
  const no = created.body.data.employeeNo as string;
  const id = created.body.data.id as string;
  const first = await login(no, input.initialPassword);
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: input.initialPassword, newPassword: input.newPassword,
  });
  expect(changed.status).toBe(200);
  return { no, id };
}

async function payroll(query = "", token = financeToken): Promise<PayrollReport> {
  const res = await request(app).get(`/api/v1/finance/payroll${query}`).set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data as PayrollReport;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hq.id });
    expect(unit.status).toBe(201);
    const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("FIN_STORE_A", "薪资A店");
  storeBId = await newStore("FIN_STORE_B", "薪资B店");

  await newEmployee({
    name: "薪资甲", roles: [ROLE_CODES.STAFF], storeId: storeAId, salary: 7000,
    initialPassword: "StaffA@123", newPassword: "NewStaffA@1",
  });
  await newEmployee({
    name: "薪资乙", roles: [ROLE_CODES.STAFF], storeId: storeAId, salary: 8000,
    initialPassword: "StaffB@123", newPassword: "NewStaffB@1",
  });
  await newEmployee({
    name: "薪资丙", roles: [ROLE_CODES.STAFF], storeId: storeBId, salary: 9000,
    initialPassword: "StaffC@123", newPassword: "NewStaffC@1",
  });

  financeToken = await login(
    (await newEmployee({
      name: "财务薪资", roles: [ROLE_CODES.FINANCE], salary: 10000,
      initialPassword: "FinPay@123", newPassword: "NewFinPay@1",
    })).no,
    "NewFinPay@1",
  );
  chefToken = await login(
    (await newEmployee({
      name: "后厨薪资", roles: [ROLE_CODES.HEAD_CHEF], storeId: storeAId, salary: 6000,
      initialPassword: "ChefPay@123", newPassword: "NewChefPay@1",
    })).no,
    "NewChefPay@1",
  );
});

describe("薪资：权限", () => {
  it("财务与超管可读，门店职能线与未登录被拒", async () => {
    expect((await request(app).get("/api/v1/finance/payroll").set(auth(financeToken))).status).toBe(200);
    expect((await request(app).get("/api/v1/finance/payroll").set(auth(superToken))).status).toBe(200);
    expect((await request(app).get("/api/v1/finance/payroll").set(auth(chefToken))).status).toBe(403);
    expect((await request(app).get("/api/v1/finance/payroll")).status).toBe(401);
  });

  it("指定不可见门店 → 403", async () => {
    const res = await request(app)
      .get("/api/v1/finance/payroll?storeId=00000000-0000-4000-8000-000000000000")
      .set(auth(financeToken));
    expect(res.status).toBe(403);
  });
});

describe("薪资：汇总口径", () => {
  it("按门店汇总在职月薪，人数与金额正确", async () => {
    const r = await payroll();
    const a = r.byStore.find((s) => s.storeId === storeAId);
    const b = r.byStore.find((s) => s.storeId === storeBId);
    // A 店：薪资甲 7000 + 薪资乙 8000 + 后厨薪资 6000 = 21000，3 人
    expect(a?.employeeCount).toBe(3);
    expect(a?.monthlySalaryTotal).toBe(21000);
    // B 店：薪资丙 9000，1 人
    expect(b?.employeeCount).toBe(1);
    expect(b?.monthlySalaryTotal).toBe(9000);
  });

  it("指定单店只返回该店；敏感字段（银行卡号）不在响应里", async () => {
    const one = await payroll(`?storeId=${storeAId}`);
    expect(one.byStore.every((s) => s.storeId === storeAId)).toBe(true);
    expect(one.byStore.some((s) => s.storeId === storeAId)).toBe(true);
    const raw = await request(app).get(`/api/v1/finance/payroll?storeId=${storeAId}`).set(auth(financeToken));
    expect(JSON.stringify(raw.body)).not.toContain("6222021234567890123");
    expect(raw.body.data.employees.every((e: Record<string, unknown>) => !("bankCardNo" in e))).toBe(true);
  });

  it("停用员工不计入在职薪资", async () => {
    const before = await payroll(`?storeId=${storeAId}`);
    const target = before.employees.find((e) => e.name === "薪资乙")!;
    const disabled = await request(app)
      .post(`/api/v1/employees/${target.employeeId}/disable`)
      .set(auth(superToken));
    expect(disabled.status).toBe(200);
    const after = await payroll(`?storeId=${storeAId}`);
    expect(after.byStore[0]!.employeeCount).toBe(before.byStore[0]!.employeeCount - 1);
    expect(after.byStore[0]!.monthlySalaryTotal).toBe(before.byStore[0]!.monthlySalaryTotal - 8000);
  });
});
