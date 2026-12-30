/**
 * 集成测试：销售报表·时段分布（按北京时间下单小时 + 午市/晚市/其他）。
 * 覆盖：24 小时补零、北京小时归桶、三段合计/占比、未收款单不计入、门店范围与权限。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type SalesByHourReport } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";

let superToken = "";
let managerToken = "";
let storeAId = "";
let storeBId = "";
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

async function moveOrderTime(id: string, utcIso: string): Promise<void> {
  await pool.query("UPDATE orders SET created_at = $1, order_no = $2 WHERE id = $3", [
    utcIso,
    `SO-H${id.replace(/-/g, "").slice(0, 20)}`,
    id,
  ]);
}

async function byHour(query: string, token = superToken) {
  return request(app).get(`/api/v1/reports/sales/by-hour${query}`).set(auth(token));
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

  storeAId = await newStore("HOUR_A", "时段A店", hq.id);
  storeBId = await newStore("HOUR_B", "时段B店", hq.id);

  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "HOUR_GOODS", name: "时段测试菜", pricingType: "FIXED", unit: "份",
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

  const phone = `136${String(Date.now()).slice(-8)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name: "时段店长", phone, roles: [ROLE_CODES.STORE_MANAGER], storeId: storeAId,
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Mgr@123456",
  });
  expect(created.status).toBe(201);
  const no = created.body.data.employeeNo as string;
  const firstMgr = await login(no, "Mgr@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(firstMgr))
    .send({ oldPassword: "Mgr@123456", newPassword: "MgrNew@123456" });
  expect(changed.status).toBe(200);
  managerToken = await login(no, "MgrNew@123456");

  // A 店：北京 12:30（UTC 04:30）30 元 + 北京 12:45 60 元（午市合计 90 / 2 单）；
  //       北京 19:00（UTC 11:00）30 元（晚市）
  const a1 = await newPaidOrder(storeAId, storeGoodsAId, 1);
  await moveOrderTime(a1, "2026-06-15T04:30:00.000Z");
  const a2 = await newPaidOrder(storeAId, storeGoodsAId, 2);
  await moveOrderTime(a2, "2026-06-15T04:45:00.000Z");
  const a3 = await newPaidOrder(storeAId, storeGoodsAId, 1);
  await moveOrderTime(a3, "2026-06-15T11:00:00.000Z");
  // B 店：北京 09:00（其他时段）30 元
  const b1 = await newPaidOrder(storeBId, storeGoodsBId, 1);
  await moveOrderTime(b1, "2026-06-15T01:00:00.000Z");
  // 未收款单（北京 12:00）不应计入
  const unpaid = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId: storeAId, tableNo: "R01", items: [{ storeGoodsId: storeGoodsAId, quantity: 5 }],
  });
  expect(unpaid.status).toBe(201);
  await moveOrderTime(unpaid.body.data.id as string, "2026-06-15T04:00:00.000Z");
});

const RANGE = "?startDate=2026-06-15&endDate=2026-06-15";

describe("销售报表·时段分布", () => {
  it("按北京时间小时归桶，24 小时补零，午市/晚市/其他占比与合计正确", async () => {
    const res = await byHour(`${RANGE}&storeId=${storeAId}`);
    expect(res.status).toBe(200);
    const d = res.body.data as SalesByHourReport;
    expect(d.range).toEqual({ startDate: "2026-06-15", endDate: "2026-06-15" });
    expect(d.hours).toHaveLength(24);
    expect(d.hours.map((h) => h.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(d.hours.find((h) => h.hour === 12)).toEqual({ hour: 12, orderCount: 2, totalAmount: 90 });
    expect(d.hours.find((h) => h.hour === 19)).toEqual({ hour: 19, orderCount: 1, totalAmount: 30 });
    expect(d.hours.find((h) => h.hour === 4)?.totalAmount).toBe(0);
    expect(d.hours.reduce((sum, h) => sum + h.totalAmount, 0)).toBe(120);

    const lunch = d.periods.find((p) => p.key === "LUNCH")!;
    const dinner = d.periods.find((p) => p.key === "DINNER")!;
    const other = d.periods.find((p) => p.key === "OTHER")!;
    expect(lunch).toMatchObject({ label: "午市", orderCount: 2, totalAmount: 90, sharePct: 75 });
    expect(dinner).toMatchObject({ label: "晚市", orderCount: 1, totalAmount: 30, sharePct: 25 });
    expect(other).toMatchObject({ label: "其他", orderCount: 0, totalAmount: 0, sharePct: 0 });
  });

  it("全部门店合计包含其他时段；门店店长只能看本店，越店 403，无数据全零", async () => {
    const all = await byHour(RANGE);
    expect(all.status).toBe(200);
    const allData = all.body.data as SalesByHourReport;
    expect(allData.periods.find((p) => p.key === "LUNCH")?.totalAmount).toBe(90);
    expect(allData.periods.find((p) => p.key === "DINNER")?.totalAmount).toBe(30);
    expect(allData.periods.find((p) => p.key === "OTHER")?.totalAmount).toBe(30);
    expect(allData.periods.find((p) => p.key === "OTHER")?.sharePct).toBe(20);
    expect(allData.periods.reduce((sum, p) => sum + p.totalAmount, 0)).toBe(150);

    // 店长（A 店）可读本店（不传 storeId 仅本店）
    const mgr = await byHour(RANGE, managerToken);
    expect(mgr.status).toBe(200);
    const mgrData = mgr.body.data as SalesByHourReport;
    expect(mgrData.periods.find((p) => p.key === "LUNCH")?.totalAmount).toBe(90);
    expect(mgrData.periods.find((p) => p.key === "OTHER")?.totalAmount).toBe(0);
    expect((await byHour(`${RANGE}&storeId=${storeBId}`, managerToken)).status).toBe(403);

    // 无订单区间：24 小时全零、占比 0
    const empty = await byHour("?startDate=2026-06-01&endDate=2026-06-01");
    expect(empty.status).toBe(200);
    const emptyData = empty.body.data as SalesByHourReport;
    expect(emptyData.hours.every((h) => h.totalAmount === 0 && h.orderCount === 0)).toBe(true);
    expect(emptyData.periods.every((p) => p.totalAmount === 0 && p.sharePct === 0)).toBe(true);

    // 参数与鉴权
    expect((await byHour("?startDate=2026-06-15&endDate=2026-06-01")).status).toBe(400);
    expect((await byHour("?startDate=2026-02-30&endDate=2026-03-01")).status).toBe(400);
    expect((await request(app).get(`/api/v1/reports/sales/by-hour${RANGE}`)).status).toBe(401);
  });
});
