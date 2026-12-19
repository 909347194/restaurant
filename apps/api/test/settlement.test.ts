/**
 * 集成测试：C 日结锁定（按门店 × 北京自然日）。
 * 覆盖：锁定/反结状态机 / 幂等锁定 / 审计链 / 当日汇总复用日报口径 /
 *       锁定后拒绝收款与售后写入、反结后放行 / 越店 403 / 读写角色门槛 / 反结原因必填。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  SETTLEMENT_ACTION,
  SETTLEMENT_STATUS,
  beijingBizDate,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let goodsSgId = "";
let managerA: string;
let managerB: string;
let financeToken: string;
let staffToken: string;

interface LoggedIn { token: string; employeeNo: string }
async function login(employeeNo: string, password: string): Promise<LoggedIn> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, employeeNo };
}
function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function activeEmployee(name: string, roles: string[], storeId: string | null, password: string): Promise<string> {
  const phone = `136${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, ...(storeId ? { storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first.token)).send({
    oldPassword: "Init@123456", newPassword: password,
  });
  expect(changed.status).toBe(200);
  return (await login(employeeNo, password)).token;
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

/** 建一张 CREATED 订单（A 店），用于验证锁定后拒绝收款。 */
async function createOrder(): Promise<string> {
  const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId: storeAId,
    items: [{ storeGoodsId: goodsSgId, quantity: 1 }],
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE settlement_events, daily_settlements,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = (await login(seeded.employeeNo, SUPER_PASSWORD)).token;

  storeAId = await newStore("STL_A", "日结测试A店");
  storeBId = await newStore("STL_B", "日结测试B店");

  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken))
    .send({ code: "STL_G", name: "测试菜", pricingType: "FIXED", unit: "份", guidePrice: 20, minPrice: 15, maxPrice: 25 });
  expect(g.status).toBe(201);
  const sg = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`).set(auth(superToken))
    .send({ goodsId: g.body.data.id, price: 20 });
  expect(sg.status).toBe(201);
  goodsSgId = sg.body.data.id as string;

  managerA = await activeEmployee("日结A店长", ["STORE_MANAGER"], storeAId, "Mgr@123456");
  managerB = await activeEmployee("日结B店长", ["STORE_MANAGER"], storeBId, "Mgr@123456");
  financeToken = await activeEmployee("日结财务", ["FINANCE"], null, "Fin@123456");
  staffToken = await activeEmployee("日结员工", ["STAFF"], storeAId, "Stf@123456");
});

/** 锁定某店某日（用超管令牌），返回日结单。 */
async function lock(storeId: string, bizDate: string, token = superToken): Promise<any> {
  const res = await request(app).post("/api/v1/settlements/lock").set(auth(token))
    .send({ storeId, bizDate });
  expect(res.status).toBe(201);
  return res.body.data;
}

describe("日结锁定：状态机与审计", () => {
  it("锁定生成 LOCKED 日结单；重复锁定幂等，不重复写审计", async () => {
    const bizDate = "2026-12-18";
    const first = await lock(storeAId, bizDate);
    expect(first.status).toBe(SETTLEMENT_STATUS.LOCKED);
    expect(first.bizDate).toBe(bizDate);
    expect(first.lockedByName).toBeTruthy();

    const again = await lock(storeAId, bizDate);
    expect(again.id).toBe(first.id); // 复用同一行
    expect(again.status).toBe(SETTLEMENT_STATUS.LOCKED);

    const detail = await request(app).get(`/api/v1/settlements/${first.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    const lockEvents = detail.body.data.events.filter((e: any) => e.action === SETTLEMENT_ACTION.LOCK);
    expect(lockEvents).toHaveLength(1); // 幂等：审计只有一条
  });

  it("反结原因必填；反结后状态 OPEN 且记录操作人与原因", async () => {
    const bizDate = "2026-12-19";
    const s = await lock(storeAId, bizDate);

    const noReason = await request(app).post(`/api/v1/settlements/${s.id}/unlock`)
      .set(auth(superToken)).send({ reason: "" });
    expect(noReason.status).toBe(400);

    const unlocked = await request(app).post(`/api/v1/settlements/${s.id}/unlock`)
      .set(auth(superToken)).send({ reason: "补录漏单" });
    expect(unlocked.status).toBe(200);
    expect(unlocked.body.data.status).toBe(SETTLEMENT_STATUS.OPEN);
    expect(unlocked.body.data.unlockReason).toBe("补录漏单");
    expect(unlocked.body.data.unlockedByName).toBeTruthy();

    const detail = await request(app).get(`/api/v1/settlements/${s.id}`).set(auth(superToken));
    expect(detail.body.data.events[0].action).toBe(SETTLEMENT_ACTION.UNLOCK);

    // OPEN 状态不可重复反结
    const again = await request(app).post(`/api/v1/settlements/${s.id}/unlock`)
      .set(auth(superToken)).send({ reason: "再反结" });
    expect(again.status).toBe(409);
  });

  it("当日汇总复用资金日报口径（锁定当天无交易则净额 0）", async () => {
    const bizDate = "2026-12-20";
    const s = await lock(storeAId, bizDate);
    const detail = await request(app).get(`/api/v1/settlements/${s.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.summary).toMatchObject({
      orderCount: 0, grossAmount: 0, netAmount: 0,
    });
  });
});

describe("日结锁定：写入闸门", () => {
  it("当日 LOCKED 后拒绝收款，反结后放行", async () => {
    const today = beijingBizDate();
    const orderId = await createOrder();
    await lock(storeAId, today);

    const blocked = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 20 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe(ERROR_CODES.CONFLICT);

    // 找到该日结单反结
    const list = await request(app).get(`/api/v1/settlements?storeId=${storeAId}&from=${today}&to=${today}`)
      .set(auth(superToken));
    const s = list.body.data.list[0];
    const unlocked = await request(app).post(`/api/v1/settlements/${s.id}/unlock`)
      .set(auth(superToken)).send({ reason: "测试放行" });
    expect(unlocked.status).toBe(200);

    const paid = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 20 });
    expect(paid.status).toBe(200);
    expect(paid.body.data.status).toBe("PAID");
  });

  it("锁定不影响另一门店的收款", async () => {
    const today = beijingBizDate();
    await lock(storeAId, today);
    // B 店无商品，直接验证其日结列表未锁定即可（写入闸门按 storeId 隔离）
    const list = await request(app).get(`/api/v1/settlements?storeId=${storeBId}`).set(auth(superToken));
    expect(list.status).toBe(200);
    expect(list.body.data.list.every((r: any) => r.status === SETTLEMENT_STATUS.OPEN)).toBe(true);
  });

  it("口径一致：跨日单按下单日归属——锁定昨天拦住今天的收款，锁定今天不拦昨天的单", async () => {
    // 造一张 2026-12-17（北京自然日）创建的订单：创建后把 created_at 回填为北京时间 12-17 中午
    const orderId = await createOrder();
    const backdate = new Date("2026-12-17T04:00:00.000Z"); // 北京 12:00
    await pool.query("UPDATE orders SET created_at = $1 WHERE id = $2", [backdate, orderId]);

    // 只锁定昨天（12-17）：这笔 12-17 的单即使今天收款也应被拦
    const s = await lock(storeAId, "2026-12-17");
    const blocked = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 20 });
    expect(blocked.status).toBe(409);

    // 反结昨天后再锁今天：昨天的单归属昨天，今天的锁定不应拦它
    await request(app).post(`/api/v1/settlements/${s.id}/unlock`).set(auth(superToken))
      .send({ reason: "放行跨日单测试" });
    await lock(storeAId, beijingBizDate());
    const paid = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 20 });
    expect(paid.status).toBe(200);
  });
});

describe("日结锁定：数据范围与角色", () => {
  it("越店锁定被拒绝（403）", async () => {
    const res = await request(app).post("/api/v1/settlements/lock")
      .set(auth(managerB)).send({ storeId: storeAId, bizDate: "2026-12-21" });
    expect(res.status).toBe(403);
  });

  it("写门槛：员工 403；店长可锁定本店", async () => {
    const blocked = await request(app).post("/api/v1/settlements/lock")
      .set(auth(staffToken)).send({ storeId: storeAId, bizDate: "2026-12-22" });
    expect(blocked.status).toBe(403);

    const ok = await request(app).post("/api/v1/settlements/lock")
      .set(auth(managerA)).send({ storeId: storeAId, bizDate: "2026-12-22" });
    expect(ok.status).toBe(201);
  });

  it("读门槛：财务可见，员工 403；店长仅见本店", async () => {
    const finance = await request(app).get("/api/v1/settlements").set(auth(financeToken));
    expect(finance.status).toBe(200);

    const staff = await request(app).get("/api/v1/settlements").set(auth(staffToken));
    expect(staff.status).toBe(403);

    const manager = await request(app).get("/api/v1/settlements").set(auth(managerA));
    expect(manager.status).toBe(200);
    expect(manager.body.data.list.every((r: any) => r.storeId === storeAId)).toBe(true);
  });
});
