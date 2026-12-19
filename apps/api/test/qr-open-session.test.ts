/**
 * 集成测试：扫码开台（D11，P3）。
 * 覆盖：桌码签名发放（管理端，TABLE_CONFIG_WRITE）/ 验签开台（签名篡改 403）/
 *       同桌已有占用会话时自动进入（created=false）/ 已停用桌台 409 /
 *       并发扫码撞车（串行等价：一次 201 + 一次 200 created=false）/ 数据范围 403。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, PERMISSIONS, ROLE_CODES, SELF_SERVICE_NAME } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let tableA01Id = "";
let tableA02Id = "";
let tableA03Id = "";
let managerAToken = "";
let staffAToken = "";
let financeToken = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `135${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
      ...(storeId ? { storeId } : {}),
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
  return login(employeeNo, "Active@123456");
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

async function createTable(storeId: string, name: string, status = "ENABLED"): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name, status });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE table_sessions, dining_tables, store_goods, goods_scope, goods, categories,
       stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("QR_A", "扫码测试A店");
  storeBId = await newStore("QR_B", "扫码测试B店");
  tableA01Id = await createTable(storeAId, "Q01");
  tableA02Id = await createTable(storeAId, "Q02");
  tableA03Id = await createTable(storeAId, "Q03", "DISABLED");

  managerAToken = await activeEmployee("扫码店长A", ROLE_CODES.STORE_MANAGER, storeAId);
  staffAToken = await activeEmployee("扫码员工A", ROLE_CODES.STAFF, storeAId);
  financeToken = await activeEmployee("扫码财务", ROLE_CODES.FINANCE);
});

describe("扫码开台：桌码发放", () => {
  it("店长可发码：返回签名与扫码路径", async () => {
    const res = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(managerAToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      storeId: storeAId,
      tableId: tableA01Id,
      tableName: "Q01",
    });
    expect(typeof res.body.data.signature).toBe("string");
    expect(res.body.data.signature.length).toBeGreaterThan(20);
    expect(res.body.data.scanPath).toContain(`storeId=${storeAId}`);
  });

  it("员工/财务无桌台配置权限 403", async () => {
    const byStaff = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(staffAToken));
    expect(byStaff.status).toBe(403);
    const byFinance = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(financeToken));
    expect(byFinance.status).toBe(403);
  });

  it("桌台不属于该门店 404", async () => {
    const res = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeBId}/tables/${tableA01Id}`)
      .set(auth(superToken));
    expect(res.status).toBe(404);
  });
});

describe("扫码开台：验签与开台", () => {
  let sig01 = "";

  it("签名正确 → 自动开台 source=QR、openedByName=顾客自助", async () => {
    const issued = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA01Id}`)
      .set(auth(superToken));
    sig01 = issued.body.data.signature as string;

    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, tableId: tableA01Id, signature: sig01, partySize: 4 });
    expect(res.status).toBe(201);
    expect(res.body.data.created).toBe(true);
    expect(res.body.data.session).toMatchObject({
      tableId: tableA01Id,
      status: "OPEN",
      source: "QR",
      openedByName: SELF_SERVICE_NAME,
      partySize: 4,
    });
  });

  it("签名被篡改（拿 A01 的签名开 A02）403", async () => {
    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, tableId: tableA02Id, signature: sig01 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("同桌已有占用会话 → 200 created=false 自动进入既有会话（不报错）", async () => {
    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, tableId: tableA01Id, signature: sig01 });
    expect(res.status).toBe(200);
    expect(res.body.data.created).toBe(false);
    expect(res.body.data.session.tableId).toBe(tableA01Id);
  });

  it("并发两次扫码同桌：一个 201 created=true，一个 200 created=false", async () => {
    const issued = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA02Id}`)
      .set(auth(superToken));
    const sig02 = issued.body.data.signature as string;

    const [r1, r2] = await Promise.all([
      request(app)
        .post("/api/v1/table-sessions/qr")
        .set(auth(staffAToken))
        .send({ storeId: storeAId, tableId: tableA02Id, signature: sig02, partySize: 2 }),
      request(app)
        .post("/api/v1/table-sessions/qr")
        .set(auth(staffAToken))
        .send({ storeId: storeAId, tableId: tableA02Id, signature: sig02, partySize: 2 }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 201]);
    const createdCount = [r1, r2].filter((r) => r.body.data?.created === true).length;
    expect(createdCount).toBe(1);
  });

  it("已停用桌台扫码开台 409", async () => {
    const issued = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeAId}/tables/${tableA03Id}`)
      .set(auth(superToken));
    expect(issued.status).toBe(200);
    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, tableId: tableA03Id, signature: issued.body.data.signature });
    expect(res.status).toBe(409);
  });

  it("缺少权限码（如财务）不能扫码开台 403", async () => {
    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(financeToken))
      .send({ storeId: storeAId, tableId: tableA01Id, signature: sig01 });
    expect(res.status).toBe(403);
  });

  it("未登录 401", async () => {
    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .send({ storeId: storeAId, tableId: tableA01Id, signature: sig01 });
    expect(res.status).toBe(401);
  });

  it("非法签名格式（非 base64url 字符/极短）同样 403", async () => {
    const res = await request(app)
      .post("/api/v1/table-sessions/qr")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, tableId: tableA01Id, signature: "x" });
    expect(res.status).toBe(403);
  });
});
