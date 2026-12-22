/**
 * 集成测试：员工本人工资条（GET /api/v1/payroll/me）。
 * 覆盖：未登录 401；只能读本人（同事查不到我的行、我也查不到同事的行）；不带 month 取最近月；
 *       月份格式非法 400；应发/扣款/实发与明细项一致；months 倒序。
 * 工资单的写入端（财务核算）不在本里程碑，测试数据用 SQL 直接落库模拟。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeId = "";
let staffAId = "";
let staffAToken = "";
let staffBToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(
  name: string,
  role: string,
  targetStoreId: string | null,
): Promise<{ token: string; id: string }> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
      ...(targetStoreId ? { storeId: targetStoreId } : {}),
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return { token: await login(employeeNo, "Active@123456"), id };
}

/** 直接落库一张工资单（含明细），返回工资单 id */
async function seedStatement(
  employeeId: string,
  month: string,
  items: { kind: string; category: string; label: string; amount: number }[],
  status: "DRAFT" | "CONFIRMED" | "PAID" = "PAID",
): Promise<string> {
  const gross = items
    .filter((item) => item.kind === "EARNING")
    .reduce((sum, item) => sum + item.amount, 0);
  const deduction = items
    .filter((item) => item.kind === "DEDUCTION")
    .reduce((sum, item) => sum + item.amount, 0);
  const net = gross - deduction;
  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO payroll_statements
       (store_id, employee_id, period_month, status, gross_amount, deduction_amount, net_amount, paid_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      storeId,
      employeeId,
      month,
      status,
      gross,
      deduction,
      net,
      status === "PAID" ? new Date().toISOString() : null,
    ],
  );
  const statementId = inserted.rows[0]!.id;
  for (const [index, item] of items.entries()) {
    await pool.query(
      `INSERT INTO payroll_statement_items (statement_id, kind, category, label, amount, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [statementId, item.kind, item.category, item.label, item.amount, index],
    );
  }
  return statementId;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE payroll_statement_items, payroll_statements, refresh_tokens, employees,
       stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "PAY_A", name: "工资测试A店", type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const staffA = await activeEmployee("工资员工A", ROLE_CODES.STAFF, storeId);
  staffAId = staffA.id;
  staffAToken = staffA.token;
  staffBToken = (await activeEmployee("工资员工B", ROLE_CODES.STAFF, storeId)).token;
});

afterAll(async () => {
  await pool.end();
});

describe("工资条：本人只读", () => {
  it("未登录 401", async () => {
    const res = await request(app).get("/api/v1/payroll/me");
    expect(res.status).toBe(401);
  });

  it("没有工资单时返回 statement=null，不是错误", async () => {
    const res = await request(app).get("/api/v1/payroll/me").set(auth(staffAToken));
    expect(res.status).toBe(200);
    expect(res.body.data.statement).toBeNull();
    expect(res.body.data.months).toEqual([]);
  });

  it("金额由应发减扣款得出，明细项原样下发（扣款金额非负）", async () => {
    await seedStatement(staffAId, "2026-11", [
      { kind: "EARNING", category: "BASE", label: "基本工资", amount: 6000 },
      { kind: "EARNING", category: "OVERTIME", label: "加班费", amount: 320.5 },
      { kind: "DEDUCTION", category: "SOCIAL_INSURANCE", label: "社保个人部分", amount: 480 },
      { kind: "DEDUCTION", category: "TAX", label: "个人所得税", amount: 39.5 },
    ]);

    const res = await request(app).get("/api/v1/payroll/me?month=2026-11").set(auth(staffAToken));
    expect(res.status).toBe(200);
    const statement = res.body.data.statement;
    expect(statement.month).toBe("2026-11");
    expect(statement.status).toBe("PAID");
    expect(statement.grossAmount).toBe(6320.5);
    expect(statement.deductionAmount).toBe(519.5);
    expect(statement.netAmount).toBe(5801);
    expect(statement.items).toHaveLength(4);
    expect(statement.items[2]).toMatchObject({
      kind: "DEDUCTION",
      category: "SOCIAL_INSURANCE",
      amount: 480,
    });
    expect(typeof statement.paidAt).toBe("string");
  });

  it("不带 month 返回最近一个有工资单的月份；months 倒序", async () => {
    await seedStatement(staffAId, "2026-12", [
      { kind: "EARNING", category: "BASE", label: "基本工资", amount: 6000 },
    ]);
    const res = await request(app).get("/api/v1/payroll/me").set(auth(staffAToken));
    expect(res.status).toBe(200);
    expect(res.body.data.month).toBe("2026-12");
    expect(res.body.data.months).toEqual(["2026-12", "2026-11"]);
  });

  it("只能读本人：同事查同一个月拿到 null，且 months 里没有别人的月份", async () => {
    const res = await request(app).get("/api/v1/payroll/me?month=2026-12").set(auth(staffBToken));
    expect(res.status).toBe(200);
    expect(res.body.data.month).toBe("2026-12");
    expect(res.body.data.statement).toBeNull();
    expect(res.body.data.months).toEqual([]);
  });

  it("未发放的工资单不带发放时间（PAID 与 paid_at 约束）", async () => {
    const staffC = await activeEmployee("工资员工C", ROLE_CODES.STAFF, storeId);
    await pool.query(
      `INSERT INTO payroll_statements
         (store_id, employee_id, period_month, status, gross_amount, deduction_amount, net_amount)
       VALUES ($1, $2, '2026-12', 'DRAFT', 5000, 0, 5000)`,
      [storeId, staffC.id],
    );
    const res = await request(app).get("/api/v1/payroll/me?month=2026-12").set(auth(staffC.token));
    expect(res.status).toBe(200);
    expect(res.body.data.statement.status).toBe("DRAFT");
    expect(res.body.data.statement.paidAt).toBeNull();
  });

  it("月份格式非法 400", async () => {
    const res = await request(app).get("/api/v1/payroll/me?month=2026-13").set(auth(staffAToken));
    expect(res.status).toBe(400);
  });
});
