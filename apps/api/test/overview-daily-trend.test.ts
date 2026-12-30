/**
 * 集成测试：经营总览·门店日趋势（近 7/14/30 天各店每日营业额与订单数）。
 * 覆盖：日期补零与合计、北京自然日归日、未收款单不计入、days 校验、权限与空门店补零。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type OverviewDailyTrend } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
const END_DATE = "2026-06-15";

let superToken = "";
let managerToken = "";
let storeAId = "";
let storeBId = "";
let storeCId = "";
let storeGoodsAId = "";
let storeGoodsBId = "";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newStore(code: string, name: string, parentId: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name, type: "STORE", parentId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

async function newPaidOrder(storeId: string, storeGoodsId: string, quantity = 1): Promise<string> {
  const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId, tableNo: "R01", items: [{ storeGoodsId, quantity }],
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const paid = await request(app).post(`/api/v1/orders/${id}/pay`).set(auth(superToken)).send({
    paymentMethod: "CASH", receivedAmount: 1000,
  });
  expect(paid.status).toBe(200);
  return id;
}

/** 把订单挪到指定 UTC 时刻（报表按北京自然日归日）；顺带换单号避免占用当日序号。 */
async function moveOrderTime(id: string, utcIso: string): Promise<void> {
  await pool.query("UPDATE orders SET created_at = $1, order_no = $2 WHERE id = $3", [
    utcIso,
    `SO-D${id.replace(/-/g, "").slice(0, 20)}`,
    id,
  ]);
}

async function trend(query = "", token = superToken) {
  return request(app).get(`/api/v1/reports/overview/daily-trend${query}`).set(auth(token));
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("TREND_A", "趋势A店", hq.id);
  storeBId = await newStore("TREND_B", "趋势B店", hq.id);
  storeCId = await newStore("TREND_C", "趋势空店C", hq.id);

  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "TREND_GOODS", name: "趋势测试菜", pricingType: "FIXED", unit: "份",
    guidePrice: 30, minPrice: 25, maxPrice: 35,
  });
  expect(g.status).toBe(201);
  for (const [storeId, key] of [[storeAId, "a"], [storeBId, "b"]] as const) {
    const sg = await request(app).post(`/api/v1/store/stores/${storeId}/goods`).set(auth(superToken))
      .send({ goodsId: g.body.data.id, price: 30 });
    expect(sg.status).toBe(201);
    if (key === "a") storeGoodsAId = sg.body.data.id as string;
    else storeGoodsBId = sg.body.data.id as string;
  }

  // 店长（A 店）：经营总览仅财务/超管可见，用于断言 403
  const phone = `137${String(Date.now()).slice(-8)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name: "趋势店长", phone, roles: [ROLE_CODES.STORE_MANAGER], storeId: storeAId,
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Mgr@123456",
  });
  expect(created.status).toBe(201);
  const no = created.body.data.employeeNo as string;
  const firstMgr = await login(no, "Mgr@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(firstMgr))
    .send({ oldPassword: "Mgr@123456", newPassword: "MgrNew@123456" });
  expect(changed.status).toBe(200);
  managerToken = await login(no, "MgrNew@123456");

  // A 店：北京 6-15 两单（30×2=60），北京 6-13 一单 30；B 店：北京 6-14 一单 30；
  // 另有一张未收款单（不应计入）。
  const a15 = await newPaidOrder(storeAId, storeGoodsAId, 2);
  await moveOrderTime(a15, "2026-06-15T02:00:00.000Z");
  const a13 = await newPaidOrder(storeAId, storeGoodsAId, 1);
  await moveOrderTime(a13, "2026-06-13T02:00:00.000Z");
  const b14 = await newPaidOrder(storeBId, storeGoodsBId, 1);
  // UTC 6-13 16:30 = 北京 6-14 00:30：验证按北京自然日归到 6-14，而不是 UTC 6-13
  await moveOrderTime(b14, "2026-06-13T16:30:00.000Z");
  const unpaid = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId: storeAId, tableNo: "R01", items: [{ storeGoodsId: storeGoodsAId, quantity: 5 }],
  });
  expect(unpaid.status).toBe(201);
  await moveOrderTime(unpaid.body.data.id as string, "2026-06-15T03:00:00.000Z");
});

describe("经营总览·门店日趋势", () => {
  it("近 7 天按门店×北京自然日补零，合计与单店汇总一致，未收款单不计入", async () => {
    const res = await trend(`?endDate=${END_DATE}&days=7`);
    expect(res.status).toBe(200);
    const d = res.body.data as OverviewDailyTrend;
    expect(d.days).toBe(7);
    expect(d.endDate).toBe(END_DATE);
    expect(d.dates).toEqual([
      "2026-06-09", "2026-06-10", "2026-06-11", "2026-06-12", "2026-06-13", "2026-06-14", "2026-06-15",
    ]);
    expect(d.stores.map((s) => s.storeName)).toEqual(["趋势A店", "趋势B店", "趋势空店C"]);

    const a = d.stores.find((s) => s.storeId === storeAId)!;
    expect(a.cells).toHaveLength(7);
    expect(a.cells.find((c) => c.date === "2026-06-15")).toEqual({ date: "2026-06-15", amount: 60, orderCount: 1 });
    expect(a.cells.find((c) => c.date === "2026-06-13")).toEqual({ date: "2026-06-13", amount: 30, orderCount: 1 });
    expect(a.cells.find((c) => c.date === "2026-06-14")).toEqual({ date: "2026-06-14", amount: 0, orderCount: 0 });
    expect(a.totalAmount).toBe(90);
    expect(a.orderCount).toBe(2);

    // 北京自然日归日：UTC 6-13 16:30 归到北京 6-14
    const b = d.stores.find((s) => s.storeId === storeBId)!;
    expect(b.cells.find((c) => c.date === "2026-06-14")).toEqual({ date: "2026-06-14", amount: 30, orderCount: 1 });
    expect(b.cells.find((c) => c.date === "2026-06-13")?.amount).toBe(0);
    expect(b.totalAmount).toBe(30);

    // 无经营数据的门店也补零行，不缺席
    const c = d.stores.find((s) => s.storeId === storeCId)!;
    expect(c.totalAmount).toBe(0);
    expect(c.cells.every((x) => x.amount === 0 && x.orderCount === 0)).toBe(true);

    // 每日合计 = 各店当日之和
    expect(d.dailyTotals.find((x) => x.date === "2026-06-15")).toEqual({ date: "2026-06-15", amount: 60, orderCount: 1 });
    expect(d.dailyTotals.find((x) => x.date === "2026-06-14")).toEqual({ date: "2026-06-14", amount: 30, orderCount: 1 });
    expect(d.dailyTotals.reduce((sum, x) => sum + x.amount, 0)).toBe(120);
  });

  it("days 只接受 7/14/30，缺省 7 天；非法日期/天数/未登录/无权角色按契约拦截", async () => {
    const d14 = await trend(`?endDate=${END_DATE}&days=14`);
    expect(d14.status).toBe(200);
    expect(d14.body.data.days).toBe(14);
    expect(d14.body.data.dates).toHaveLength(14);
    expect(d14.body.data.dates[0]).toBe("2026-06-02");

    const d30 = await trend(`?endDate=${END_DATE}&days=30`);
    expect(d30.status).toBe(200);
    expect(d30.body.data.dates).toHaveLength(30);

    const def = await trend("");
    expect(def.status).toBe(200);
    expect(def.body.data.days).toBe(7);
    expect(def.body.data.dates).toHaveLength(7);

    expect((await trend(`?endDate=${END_DATE}&days=5`)).status).toBe(400);
    expect((await trend("?endDate=2026-02-30&days=7")).status).toBe(400);
    expect((await trend(`?endDate=${END_DATE}&days=7`, managerToken)).status).toBe(403);
    expect((await request(app).get("/api/v1/reports/overview/daily-trend")).status).toBe(401);
  });
});
