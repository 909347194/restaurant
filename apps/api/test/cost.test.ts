/**
 * 集成测试：成本分析（店外管理端只读）。
 * 食材成本取自库存 SALE/RETURN 流水——由收款与退菜业务事件写入，
 * 不在前端拼成本、不直连任何店内操作端；人员成本取自在职员工月薪。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let storeId = "";
let orderId = "";
let orderItemId = "";
let today = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** 北京自然日，与后端 resolveRange / 前端 date 工具同口径。 */
function beijingToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE inventory_movements, inventories, purchase_order_items, purchase_orders,
       order_adjustments, order_items, orders, store_goods, goods_scope, goods, categories,
       stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  const login = await request(app).post("/api/v1/auth/login").send({
    employeeNo: seeded.employeeNo, password: SUPER_PASSWORD,
  });
  expect(login.status).toBe(200);
  superToken = login.body.data.accessToken as string;
  today = beijingToday();

  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code: "COST_STORE", name: "成本测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const goods = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "COST_DISH", name: "成本测试菜", pricingType: "FIXED", unit: "份",
    guidePrice: 10, minPrice: 5, maxPrice: 20,
  });
  expect(goods.status).toBe(201);
  const goodsId = goods.body.data.id as string;

  const purchase = await request(app).post("/api/v1/stock/purchases").set(auth(superToken)).send({
    storeId, items: [{ goodsId, quantity: 5, unitCost: 2 }],
  });
  expect(purchase.status).toBe(201);
  const approved = await request(app)
    .post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`).set(auth(superToken));
  expect(approved.status).toBe(200);

  const sg = await request(app).post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken)).send({ goodsId, price: 10 });
  expect(sg.status).toBe(201);
  const order = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId, items: [{ storeGoodsId: sg.body.data.id, quantity: 2 }],
  });
  expect(order.status).toBe(201);
  orderId = order.body.data.id as string;
  orderItemId = order.body.data.items[0].id as string;
  const paid = await request(app).post(`/api/v1/orders/${orderId}/pay`).set(auth(superToken))
    .send({ paymentMethod: "CASH", receivedAmount: 20 });
  expect(paid.status).toBe(200);
});

describe("成本分析：API 唯一事实源", () => {
  it("食材成本来自收款事件写入的库存流水，不是手填标准价", async () => {
    const res = await request(app).get(`/api/v1/reports/cost?startDate=${today}&endDate=${today}&storeId=${storeId}`)
      .set(auth(superToken));
    expect(res.status).toBe(200);
    const report = res.body.data;
    expect(report.range).toEqual({ startDate: today, endDate: today });
    expect(report.summary.netAmount).toBe(20);
    // 采购 5 份 @2 元，收款扣减 2 份 → 食材成本 4 元
    expect(report.summary.goodsCost).toBe(4);
    expect(report.summary.laborCost).toBe(0); // 超管无门店，不计入门店人员成本
    expect(report.summary.grossProfit).toBe(16);
    expect(report.summary.costRate).toBe(20);
    expect(report.byStore).toHaveLength(1);
    expect(report.byStore[0]).toMatchObject({ storeId, netAmount: 20, goodsCost: 4, grossProfit: 16 });
    expect(report.trend.some((p: { label: string; goodsCost: number }) => p.label === today && p.goodsCost === 4)).toBe(true);
  });

  it("退菜冲回后食材成本按 RETURN 流水减少，净额同步下降", async () => {
    const adjusted = await request(app).post("/api/v1/order-adjustments").set(auth(superToken)).send({
      orderId, type: "RETURN_ITEM", reason: "成本测试退一份",
      items: [{ orderItemId, quantity: 1 }],
    });
    expect(adjusted.status).toBe(201);
    expect(adjusted.body.data.amount).toBe(10);

    const res = await request(app).get(`/api/v1/reports/cost?startDate=${today}&endDate=${today}&storeId=${storeId}`)
      .set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.data.summary.goodsCost).toBe(2); // SALE 4 − RETURN 2
    expect(res.body.data.summary.netAmount).toBe(10);
    expect(res.body.data.summary.grossProfit).toBe(8);
  });

  it("未登录 401；日期区间非法走统一校验", async () => {
    const anonymous = await request(app).get(`/api/v1/reports/cost?startDate=${today}&endDate=${today}`);
    expect(anonymous.status).toBe(401);
    const invalid = await request(app)
      .get(`/api/v1/reports/cost?startDate=2026-02-30&endDate=${today}`).set(auth(superToken));
    expect(invalid.status).toBe(400);
  });
});
