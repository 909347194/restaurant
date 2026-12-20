/**
 * 技术债收尾验证：敏感字段加密 / 过期 refresh token 清理 / 强制改密路由守卫。
 * 跑在真实 PostgreSQL 测试库（restaurant_test），文件串行执行。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { runTokenCleanupOnce } from "../src/core/jobs/token-cleanup.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let superEmployeeId = "";
let testStoreId = "";

function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, refresh_tokens, employees, stores, org_closure, org_units RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  const unit = await pool.query<{ id: string }>(
    `INSERT INTO org_units (code, name, type, parent_id, status)
     VALUES ('TECH_STORE', '技术债测试门店', 'STORE', $1, 'ACTIVE') RETURNING id`,
    [hq.id],
  );
  const store = await pool.query<{ id: string }>(
    `INSERT INTO stores (org_unit_id, name, status) VALUES ($1, '技术债测试门店', 'ACTIVE') RETURNING id`,
    [unit.rows[0]!.id],
  );
  testStoreId = store.rows[0]!.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);
  const found = await pool.query<{ id: string }>("SELECT id FROM employees WHERE employee_no = $1", [seeded.employeeNo]);
  superEmployeeId = found.rows[0]!.id;
});

describe("敏感字段加密：工资卡号", () => {
  const CARD = "6222021234567890123";

  it("落库为密文，接口读写仍为明文（service 边界透明加解密）", async () => {
    const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
      name: "加密测试员工", phone: "13700001234", roles: [ROLE_CODES.STAFF],
      storeId: testStoreId,
      hireDate: "2026-01-01", monthlySalary: 5000, bankCardNo: CARD,
      initialPassword: "Encrypt@123",
    });
    expect(created.status).toBe(201);
    expect(created.body.data.bankCardNo).toBe(CARD);
    const id = created.body.data.id as string;

    const stored = await pool.query<{ bank_card_no: string }>(
      "SELECT bank_card_no FROM employees WHERE id = $1", [id],
    );
    expect(stored.rows[0]!.bank_card_no).toMatch(/^v1:/);
    expect(stored.rows[0]!.bank_card_no).not.toContain(CARD);

    const fetched = await request(app).get(`/api/v1/employees/${id}`).set(auth(superToken));
    expect(fetched.status).toBe(200);
    expect(fetched.body.data.bankCardNo).toBe(CARD);
  });

  it("更新后仍为密文；历史明文数据可读（灰度平滑兼容）", async () => {
    const found = await pool.query<{ id: string }>(
      "SELECT id FROM employees WHERE name = $1", ["加密测试员工"],
    );
    const id = found.rows[0]!.id;
    const updated = await request(app).patch(`/api/v1/employees/${id}`).set(auth(superToken))
      .send({ bankCardNo: "6222039876543210987" });
    expect(updated.status).toBe(200);
    const stored = await pool.query<{ bank_card_no: string }>(
      "SELECT bank_card_no FROM employees WHERE id = $1", [id],
    );
    expect(stored.rows[0]!.bank_card_no).toMatch(/^v1:/);

    await pool.query("UPDATE employees SET bank_card_no = $1 WHERE id = $2", ["1234567890123456", id]);
    const legacy = await request(app).get(`/api/v1/employees/${id}`).set(auth(superToken));
    expect(legacy.body.data.bankCardNo).toBe("1234567890123456");
  });
});

describe("过期 refresh token 定时清理", () => {
  it("单次清理只删过期会话，未过期会话保留", async () => {
    const expiredHash = `expired-${Date.now()}`;
    const liveHash = `live-${Date.now()}`;
    await pool.query(
      `INSERT INTO refresh_tokens (employee_id, family_id, token_hash, token_version, expires_at)
       VALUES ($1, gen_random_uuid(), $2, 0, now() - interval '1 day'),
              ($1, gen_random_uuid(), $3, 0, now() + interval '1 day')`,
      [superEmployeeId, expiredHash, liveHash],
    );
    const removed = await runTokenCleanupOnce();
    expect(removed).toBeGreaterThanOrEqual(1);
    const rows = await pool.query<{ token_hash: string }>(
      "SELECT token_hash FROM refresh_tokens WHERE token_hash = ANY($1)", [[expiredHash, liveHash]],
    );
    expect(rows.rows.map((r) => r.token_hash)).toEqual([liveHash]);
  });
});

describe("强制改密守卫：覆盖全部业务路由", () => {
  it("未改密账户访问任一业务路由都被 40301 硬拦", async () => {
    const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
      name: "未改密守卫测试", phone: "13700005678", roles: [ROLE_CODES.STAFF],
      storeId: testStoreId,
      hireDate: "2026-01-01", monthlySalary: 5000, initialPassword: "First@123456",
    });
    expect(created.status).toBe(201);
    const token = await login(created.body.data.employeeNo, "First@123456");

    const protectedPaths = [
      "/api/v1/store/org-units",
      "/api/v1/employees",
      "/api/v1/orders",
      "/api/v1/kds/tickets?storeId=00000000-0000-4000-8000-000000000000",
      "/api/v1/reports/sales",
    ];
    for (const path of protectedPaths) {
      const res = await request(app).get(path).set(auth(token));
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe(ERROR_CODES.PASSWORD_CHANGE_REQUIRED);
    }
  });
});
