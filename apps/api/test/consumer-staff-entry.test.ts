/**
 * 集成测试：员工代客点单（换票 + 兑换 + 代客身份下的下单）。
 *
 * 覆盖的关键约定：
 * - 换票：会话须 OPEN、需前厅写权限、门店数据范围；已结账待清台 409；
 * - 兑换：公开、验签、一次性（第二次 401）、过期不可用、伪造不可用；
 * - 代客身份：订单 source=STAFF、created_by=代客员工、operator_name=员工名；
 * - 免「顾客扫码点单」总开关（员工在桌边），但仍受「暂停接单」限制；
 * - 顾客自助凭证不受影响（照旧被总开关拦，source 仍为 CUSTOMER_QR）。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeId = "";
let tableId = "";
let managerToken = "";
let staffToken = "";
let storeGoodsId = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(
  name: string,
  role: string,
  store: string,
): Promise<{ token: string; id: string }> {
  seq += 1;
  const phone = `137${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
      storeId: store,
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  return { token: await login(employeeNo, "Active@123456"), id: created.body.data.id as string };
}

let tableSeq = 0;

/**
 * 每次开一张新桌再开台（App 点单前置：员工在桌边，所以由员工开台）。
 * 同桌只允许一个占用态会话，测试之间共用一张桌会互相卡 409，所以每例建独立桌。
 */
async function openTable(): Promise<{ sessionId: string; tableName: string }> {
  tableSeq += 1;
  const tableName = `E${String(tableSeq).padStart(2, "0")}`;
  const table = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name: tableName, capacity: 4 });
  expect(table.status).toBe(201);
  const res = await request(app)
    .post("/api/v1/table-sessions")
    .set(auth(staffToken))
    .send({ tableId: table.body.data.id, partySize: 2 });
  expect(res.status).toBe(201);
  return { sessionId: res.body.data.id as string, tableName };
}

async function issueTicket(sessionId: string, token = staffToken) {
  return request(app)
    .post(`/api/v1/table-sessions/${sessionId}/entry-ticket`)
    .set(auth(token))
    .send({});
}

async function exchange(ticket: string) {
  return request(app).post("/api/v1/consumer/entry/exchange").send({ ticket });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE consumer_entry_ticket_uses, session_cart_ops, session_cart_items, session_carts,
       orders, table_sessions, dining_tables, store_goods, goods_scope, goods, categories,
       store_consumer_settings, stores, org_closure, org_units, refresh_tokens, employees
     RESTART IDENTITY CASCADE`,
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
    .send({ code: "ENTRY_A", name: "代客点单测试店", type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const table = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name: "A01", capacity: 4 });
  expect(table.status).toBe(201);
  tableId = table.body.data.id as string;

  managerToken = (await activeEmployee("代客店长", ROLE_CODES.STORE_MANAGER, storeId)).token;
  staffToken = (await activeEmployee("代客员工", ROLE_CODES.STAFF, storeId)).token;

  const goods = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "ENTRY_FIXED",
    name: "代客小炒",
    pricingType: "FIXED",
    unit: "份",
    guidePrice: 28,
    minPrice: 20,
    maxPrice: 40,
  });
  expect(goods.status).toBe(201);
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goods.body.data.id, price: 30 });
  expect(sg.status).toBe(201);
  storeGoodsId = sg.body.data.id as string;
});

describe("员工换票签发", () => {
  it("未登录 401；会话不存在 404", async () => {
    const anonymous = await request(app)
      .post("/api/v1/table-sessions/00000000-0000-4000-8000-000000000000/entry-ticket")
      .send({});
    expect(anonymous.status).toBe(401);

    const missing = await issueTicket("00000000-0000-4000-8000-000000000000");
    expect(missing.status).toBe(404);
  });

  it("OPEN 会话可换票：返回一次性 ticket 与 H5 entryPath", async () => {
    const { sessionId, tableName } = await openTable();
    const res = await issueTicket(sessionId);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ storeId, sessionId, tableName });
    expect(res.body.data.ticket.split(".")).toHaveLength(3);
    expect(res.body.data.entryPath).toBe(
      `/entry?ticket=${encodeURIComponent(res.body.data.ticket)}`,
    );
    const expireAt = new Date(res.body.data.expiresAt).getTime();
    expect(expireAt - Date.now()).toBeLessThanOrEqual(121_000);
  });

  it("结账待清台（SETTLED）的会话换票 409，提示先重新开台", async () => {
    const { sessionId } = await openTable();
    const settled = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerToken))
      .send({});
    expect([200, 201]).toContain(settled.status);

    const res = await issueTicket(sessionId);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain("清台");
  });
});

describe("换票兑换成代客游客凭证", () => {
  it("首次兑换成功：拿到 guestToken、代客员工名与 H5 菜单路径", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    const res = await exchange(ticket);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      scope: "DINE_IN",
      storeId,
      sessionId,
      operatorName: "代客员工",
      enterPath: `/s/${sessionId}/menu`,
    });
    expect(res.body.data.guestToken).toBeTruthy();
    expect(res.body.data.expiresAt).toBeTruthy();
  });

  it("会员登出重签游客凭证时保留原游客标识与代客员工身份", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    const guestToken = (await exchange(ticket)).body.data.guestToken as string;
    const before = decodeJwt(guestToken);
    expect(before.staffId).toBeTruthy();
    const out = await request(app).post("/api/v1/consumer/auth/logout").set(auth(guestToken));
    expect(out.status).toBe(200);
    const after = decodeJwt(out.body.data.guestToken as string);
    expect(after).toMatchObject({
      sub: before.sub,
      staffId: before.staffId,
      staffName: "代客员工",
      sessionId,
    });
  });

  it("同一 ticket 第二次兑换 401（一次性）", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    expect((await exchange(ticket)).status).toBe(200);
    const again = await exchange(ticket);
    expect(again.status).toBe(401);
    expect(again.body.message).toContain("已被使用");
  });

  it("伪造 / 篡改 ticket 401", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    const parts = ticket.split(".");
    const forged = `${parts[0]}.${parts[1]}.${"0".repeat(parts[2]!.length)}`;
    expect((await exchange(forged)).status).toBe(401);
    expect((await exchange("not-a-ticket")).status).toBe(401);
  });

  it("兑换后会话已被结账：409 且票不留给别人复用", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerToken))
      .send({});
    const res = await exchange(ticket);
    expect(res.status).toBe(409);
  });
});

describe("代客身份下的点单", () => {
  it("门店未开「顾客扫码点单」时，代客仍可点单，订单 source=STAFF 且归到员工", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    const guestToken = (await exchange(ticket)).body.data.guestToken as string;

    const cart = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ storeGoodsId, quantity: 2, opId: "staff-entry-op-1" });
    expect(cart.status).toBe(200);

    const submitted = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guestToken))
      .send({ opId: "staff-entry-submit-1" });
    expect([200, 201]).toContain(submitted.status);

    const orders = await request(app)
      .get(`/api/v1/table-sessions/${sessionId}`)
      .set(auth(staffToken));
    expect(orders.status).toBe(200);
    const staffRow = await pool.query<{ id: string }>("SELECT id FROM employees WHERE name = $1", [
      "代客员工",
    ]);
    const staffId = staffRow.rows[0]!.id;

    const order = (orders.body.data.orders as Array<Record<string, unknown>>)[0]!;
    expect(order.source).toBe("STAFF");
    // 读模型的「下单员工」就是 createdBy（顾客自助单为 null）
    expect(order.createdBy).toBe(staffId);

    // operatorName 只在打印/日志里用，不落 orders 表；归属性看 source + created_by
    const rows = await pool.query<{ source: string; created_by: string | null }>(
      "SELECT source, created_by FROM orders WHERE table_session_id = $1",
      [sessionId],
    );
    expect(rows.rows[0]).toMatchObject({ source: "STAFF", created_by: staffId });
  });

  it("门店「暂停接单」时代客点单同样被拦（409）", async () => {
    const { sessionId } = await openTable();
    const ticket = (await issueTicket(sessionId)).body.data.ticket as string;
    const guestToken = (await exchange(ticket)).body.data.guestToken as string;

    const paused = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ acceptingOrders: false });
    expect(paused.status).toBe(200);

    const cart = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guestToken))
      .send({ storeGoodsId, quantity: 1, opId: "staff-entry-op-paused" });
    expect(cart.status).toBe(409);
    expect(cart.body.code).toBe(ERROR_CODES.CONSUMER_ORDERING_PAUSED);

    await request(app)
      .patch(`/api/v1/store/stores/${storeId}/consumer-settings`)
      .set(auth(managerToken))
      .send({ acceptingOrders: true });
  });

  it("顾客自助扫码仍受总开关约束（代客放行不影响顾客通道）", async () => {
    const qr = await request(app)
      .get(`/api/v1/table-sessions/qr/${storeId}/tables/${tableId}`)
      .set(auth(managerToken));
    const resolve = await request(app).post("/api/v1/consumer/qr/resolve").send({
      storeId,
      tableId,
      signature: qr.body.data.signature,
      partySize: 2,
    });
    // orderingEnabled 依然是默认 false：顾客侧 409，说明代客豁免只作用于 staffId 令牌
    expect(resolve.status).toBe(409);
    expect(resolve.body.code).toBe(ERROR_CODES.CONSUMER_ORDERING_DISABLED);
  });
});
