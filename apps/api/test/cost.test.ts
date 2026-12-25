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
    // 本期没有盘点流水：损耗率无从谈起，前端按「未盘点」展示而不是 0%
    expect(report.summary.wasteCost).toBe(0);
    expect(report.summary.countAdjustCount).toBe(0);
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

  it("盘亏计入食材成本，且 期初 + 采购 − 期末 = 实际耗用（销售耗用 + 盘盈亏）", async () => {
    // 盘点核对会写一条 COUNT_ADJUST（盘亏 1 份，账面均价 2 元）；这里直接写流水模拟核对结果，
    // 核对单本身的状态流转由 stock.test.ts 覆盖。
    const inserted = await pool.query(
      `INSERT INTO inventory_movements (store_id, goods_id, type, qty_delta, avg_cost_after, ref_type, reason, operator_id, operator_name, source)
       SELECT store_id, goods_id, 'COUNT_ADJUST', -1, avg_cost_after, 'INVENTORY_COUNT', '成本测试：盘亏 1 份', operator_id, operator_name, 'web'
       FROM inventory_movements WHERE store_id = $1 AND type = 'SALE' LIMIT 1`,
      [storeId],
    );
    expect(inserted.rowCount).toBe(1);

    const res = await request(app).get(`/api/v1/reports/cost?startDate=${today}&endDate=${today}&storeId=${storeId}`)
      .set(auth(superToken));
    expect(res.status).toBe(200);
    const d = res.body.data;
    // 销售耗用 = SALE 4 − RETURN 2；盘亏 1 份 × 2 元 = 2 → 实际耗用 4
    expect(d.summary.salesCost).toBe(2);
    expect(d.summary.wasteCost).toBe(2);
    expect(d.summary.goodsCost).toBe(4);
    expect(d.summary.wasteRate).toBe(20); // 2 ÷ 净额 10
    expect(d.summary.countAdjustCount).toBe(1); // 有 1 条盘点差异流水 → 损耗率有意义
    // 会计恒等式：期初 0 + 采购 10 − 期末 6 = 实际耗用 4
    expect(d.summary.openingInventory).toBe(0);
    expect(d.summary.purchaseAmount).toBe(10);
    expect(d.summary.closingInventory).toBe(6);
    expect(
      Math.round((d.summary.openingInventory + d.summary.purchaseAmount - d.summary.closingInventory) * 100) / 100,
    ).toBe(d.summary.goodsCost);
    // 周转天数 = 期末库存 6 ÷ 日均耗用 4 = 1.5 天（单日区间）
    expect(d.summary.inventoryTurnoverDays).toBe(1.5);
    // 单店行与合并口径同字段、同数值
    expect(d.byStore[0]).toMatchObject({ salesCost: 2, wasteCost: 2, goodsCost: 4, openingInventory: 0, purchaseAmount: 10, closingInventory: 6 });
    // 趋势的当日食材成本同样含盘亏（与汇总同口径）
    const todayPoint = d.trend.find((p: { label: string }) => p.label === today);
    expect(todayPoint.goodsCost).toBe(4);
  });

  it("人员成本按月薪 ÷ 30 × 区间天数折算，summary 与 trend 同口径", async () => {
    // 一名在职员工月薪 9000，按 30 天折日成本 300 元/天。
    const emp = await pool.query(
      `INSERT INTO employees (employee_no, name, phone, password_hash, roles, hire_date, store_id, monthly_salary, status)
       VALUES ('10009999999', '成本测试员工', '13900009999', 'x', ARRAY['STAFF'], '2025-01-01', $1, 9000, 'ACTIVE')
       RETURNING id`,
      [storeId],
    );
    expect(emp.rowCount).toBe(1);

    const oneDay = await request(app)
      .get(`/api/v1/reports/cost?startDate=${today}&endDate=${today}&storeId=${storeId}`)
      .set(auth(superToken));
    expect(oneDay.status).toBe(200);
    // 单日 = 整月 9000 摊 1 天 → 300，不再是「查一天等于整月」
    expect(oneDay.body.data.summary.laborCost).toBe(300);

    // 北京自然日回推 2 天（先减天数再补 +08:00，避免 toISOString 把 00:00 折回前一天）
    const start = new Date(
      new Date(`${today}T00:00:00+08:00`).getTime() - 2 * 86_400_000 + 8 * 3_600_000,
    ).toISOString().slice(0, 10);
    const threeDays = await request(app)
      .get(`/api/v1/reports/cost?startDate=${start}&endDate=${today}&storeId=${storeId}`)
      .set(auth(superToken));
    expect(threeDays.status).toBe(200);
    const report = threeDays.body.data;
    // 3 天 = 300 × 3，与区间等长累计
    expect(report.summary.laborCost).toBe(900);
    expect(report.byStore[0].laborCost).toBe(900);
    // 趋势的日人员成本固定为 300（旧实现 summary 是整月 9000、trend 是 900/3，两者口径不一致）；
    // 趋势只画有业务的日子，所以用「日成本 × 区间天数 = 汇总」校验，而不是对趋势求和。
    expect(report.trend.length).toBeGreaterThan(0);
    for (const point of report.trend as { laborCost: number }[]) expect(point.laborCost).toBe(300);
    expect((report.trend[0] as { laborCost: number }).laborCost * 3).toBe(report.summary.laborCost);
    // 单店行的收入侧三项与人数，是「门店独立核算」必需的最小集合
    expect(report.byStore[0].totalAmount).toBe(20);
    expect(report.byStore[0].refundAmount).toBe(10);
    expect(report.byStore[0].discountAmount).toBe(0);
    expect(report.byStore[0].staffCount).toBe(1);
    expect(report.summary.staffCount).toBe(1);

    // 单店口径 = 该店行本身：合并口径只有这一家店，所以两者必须完全相等（不会把别家摊进来）
    expect(report.summary.netAmount).toBe(report.byStore[0].netAmount);
    expect(report.summary.laborCost).toBe(report.byStore[0].laborCost);

    // 三率：同一净额下食材率 + 人工率 = 成本率（FL）
    const { netAmount, goodsCost, foodCostRate, laborRate, costRate } = report.summary;
    expect(foodCostRate).toBe(Math.round((goodsCost / netAmount) * 10000) / 100);
    expect(laborRate).toBe(Math.round((900 / netAmount) * 10000) / 100);
    expect(costRate).toBe(Math.round(((goodsCost + 900) / netAmount) * 10000) / 100);
  });

  it("未登录 401；日期区间非法走统一校验", async () => {
    const anonymous = await request(app).get(`/api/v1/reports/cost?startDate=${today}&endDate=${today}`);
    expect(anonymous.status).toBe(401);
    const invalid = await request(app)
      .get(`/api/v1/reports/cost?startDate=2026-02-30&endDate=${today}`).set(auth(superToken));
    expect(invalid.status).toBe(400);
  });
});
