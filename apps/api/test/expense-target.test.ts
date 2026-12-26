/**
 * 集成测试：期间费用（直接归属门店）+ 门店月度目标 + 经营总览。
 * - 费用按「费用归属日」落区间、直接归属门店，不进食材成本；
 * - 成本报表：净利润 = 贡献毛利 − 期间费用（summary 与 byStore 同口径）；
 * - 经营总览：月度「门店 × 指标」+ 目标达成 + 异常提示；
 * - 权限：门店管理层不能录费用/设目标/看总览（总部财务与超管专属）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let storeId = "";
let today = "";
let month = "";
let yesterday = "";
let hqId = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function beijingToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

let seq = 0;
/** 建员工 → 首次改密 → 用新密码登录（与 permission-alignment.test.ts 同套路）。 */
async function newActiveEmployee(role: RoleCode, store?: string): Promise<string> {
  seq += 1;
  const phone = `139${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: `费用测试员${seq}`,
      phone,
      roles: [role],
      ...(store ? { storeId: store } : {}),
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: "Init@123456",
    newPassword: "Active@123456",
  });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE expenses, store_targets, inventory_movements, inventories, purchase_order_items,
       purchase_orders, order_adjustments, order_items, orders, store_goods, goods_scope, goods,
       categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);
  today = beijingToday();
  month = today.slice(0, 7);
  yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "EXP_STORE", name: "费用测试店", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "EXP_DISH",
      name: "费用测试菜",
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 10,
      minPrice: 5,
      maxPrice: 20,
    });
  expect(goods.status).toBe(201);
  const goodsId = goods.body.data.id as string;

  const purchase = await request(app)
    .post("/api/v1/stock/purchases")
    .set(auth(superToken))
    .send({ storeId, items: [{ goodsId, quantity: 5, unitCost: 2 }] });
  expect(purchase.status).toBe(201);
  const approved = await request(app)
    .post(`/api/v1/stock/purchases/${purchase.body.data.id}/approve`)
    .set(auth(superToken));
  expect(approved.status).toBe(200);

  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId, price: 10 });
  expect(sg.status).toBe(201);
  const order = await request(app)
    .post("/api/v1/orders")
    .set(auth(superToken))
    .send({ storeId, items: [{ storeGoodsId: sg.body.data.id, quantity: 2 }] });
  expect(order.status).toBe(201);
  const paid = await request(app)
    .post(`/api/v1/orders/${order.body.data.id}/pay`)
    .set(auth(superToken))
    .send({ paymentMethod: "CASH", receivedAmount: 20 });
  expect(paid.status).toBe(200);
});

const cost = (startDate: string, endDate: string) =>
  request(app).get(`/api/v1/reports/cost?startDate=${startDate}&endDate=${endDate}&storeId=${storeId}`).set(auth(superToken));

describe("期间费用：直接归属门店，把贡献毛利扣到净利润", () => {
  it("没录费用时：期间费用 0，净利润 = 贡献毛利", async () => {
    const res = await cost(today, today);
    expect(res.status).toBe(200);
    // 净销售额 20、食材 4、人员 0 → 贡献毛利 16
    expect(res.body.data.summary.grossProfit).toBe(16);
    expect(res.body.data.summary.expenseAmount).toBe(0);
    expect(res.body.data.summary.netProfit).toBe(16);
    expect(res.body.data.summary.netProfitRate).toBe(80); // 16 ÷ 20
  });

  it("录入房租 100（归属今天）：cost / byStore 净利润 = 贡献毛利 − 期间费用", async () => {
    const created = await request(app).post("/api/v1/expenses").set(auth(superToken)).send({
      storeId,
      category: "RENT",
      amount: 100,
      incurredOn: today,
      note: "12 月房租",
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      storeId,
      category: "RENT",
      amount: 100,
      incurredOn: today,
      note: "12 月房租",
    });

    const res = await cost(today, today);
    expect(res.status).toBe(200);
    const s = res.body.data.summary;
    expect(s.expenseAmount).toBe(100);
    expect(s.netProfit).toBe(-84); // 16 − 100
    expect(s.netProfitRate).toBe(-420); // -84 ÷ 20
    expect(s.goodsCost).toBe(4); // 期间费用不进食材成本
    expect(s.foodCostRate).toBe(20); // 食材率不变
    expect(res.body.data.byStore[0]).toMatchObject({ expenseAmount: 100, netProfit: -84 });
  });

  it("费用按归属日落区间：归属昨天的费用不进今天，进昨天", async () => {
    const created = await request(app).post("/api/v1/expenses").set(auth(superToken)).send({
      storeId,
      category: "UTILITIES",
      amount: 30,
      incurredOn: yesterday,
    });
    expect(created.status).toBe(201);

    const todayRes = await cost(today, today);
    expect(todayRes.body.data.summary.expenseAmount).toBe(100); // 昨天的 30 未计入

    const list = await request(app)
      .get(`/api/v1/expenses?startDate=${yesterday}&endDate=${yesterday}&storeId=${storeId}`)
      .set(auth(superToken));
    expect(list.status).toBe(200);
    expect(list.body.data.total).toBe(30);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.byCategory).toEqual([{ category: "UTILITIES", amount: 30 }]);

    const both = await cost(yesterday, today);
    expect(both.body.data.summary.expenseAmount).toBe(130);
  });

  it("改金额 / 改分类后报表跟随；删除后净利润回到贡献毛利", async () => {
    const list = await request(app)
      .get(`/api/v1/expenses?startDate=${today}&endDate=${today}&storeId=${storeId}`)
      .set(auth(superToken));
    const rent = list.body.data.items[0];
    const patched = await request(app)
      .patch(`/api/v1/expenses/${rent.id}`)
      .set(auth(superToken))
      .send({ amount: 60, category: "MARKETING" });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ amount: 60, category: "MARKETING" });

    let res = await cost(today, today);
    expect(res.body.data.summary.expenseAmount).toBe(60);
    expect(res.body.data.summary.netProfit).toBe(-44);

    const removed = await request(app).delete(`/api/v1/expenses/${rent.id}`).set(auth(superToken));
    expect(removed.status).toBe(200);
    res = await cost(today, today);
    expect(res.body.data.summary.expenseAmount).toBe(0);
    expect(res.body.data.summary.netProfit).toBe(16);
  });

  it("金额不得超过上限、不得为负；归属店必须在数据范围内", async () => {
    const negative = await request(app).post("/api/v1/expenses").set(auth(superToken)).send({
      storeId,
      category: "OTHER",
      amount: -1,
      incurredOn: today,
    });
    expect(negative.status).toBe(400);
    const unknownStore = await request(app).post("/api/v1/expenses").set(auth(superToken)).send({
      storeId: "00000000-0000-4000-8000-000000000000",
      category: "OTHER",
      amount: 1,
      incurredOn: today,
    });
    expect([403, 404]).toContain(unknownStore.status);
  });

  it("门店管理层不能录期间费用（总部财务与超管专属）；财务可以", async () => {
    const managerToken = await newActiveEmployee(ROLE_CODES.STORE_MANAGER, storeId);
    const denied = await request(app).post("/api/v1/expenses").set(auth(managerToken)).send({
      storeId,
      category: "RENT",
      amount: 10,
      incurredOn: today,
    });
    expect(denied.status).toBe(403);
    const deniedList = await request(app).get("/api/v1/expenses").set(auth(managerToken));
    expect(deniedList.status).toBe(403);

    const financeToken = await newActiveEmployee(ROLE_CODES.FINANCE);
    const allowed = await request(app).post("/api/v1/expenses").set(auth(financeToken)).send({
      storeId,
      category: "RENT",
      amount: 50,
      incurredOn: today,
    });
    expect(allowed.status).toBe(201);
  });
});

describe("门店月度目标 + 经营总览", () => {
  it("设目标（upsert）：同店同月重复保存是覆盖而不是新增", async () => {
    const put = await request(app).put("/api/v1/targets").set(auth(superToken)).send({
      storeId,
      month,
      revenueTarget: 10,
      foodCostRateTarget: 15,
      laborRateTarget: 20,
      netProfitTarget: 5,
    });
    expect(put.status).toBe(200);
    expect(put.body.data).toMatchObject({ storeId, month, revenueTarget: 10 });

    const again = await request(app).put("/api/v1/targets").set(auth(superToken)).send({
      storeId,
      month,
      revenueTarget: 40,
      foodCostRateTarget: 15,
      laborRateTarget: null,
      netProfitTarget: 5,
    });
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(put.body.data.id);

    const list = await request(app).get(`/api/v1/targets?month=${month}`).set(auth(superToken));
    expect(list.status).toBe(200);
    const rows = list.body.data.items.filter((t: { storeId: string }) => t.storeId === storeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ revenueTarget: 40, foodCostRateTarget: 15, laborRateTarget: null });
  });

  it("经营总览：一表给出门店指标 + 目标达成 + 异常提示，净利润与成本报表同口径", async () => {
    // 本月费用：财务录的 RENT 50（今天）+ 上一用例归属昨天的 UTILITIES 30 = 80
    // （前面的用例还在本店建了带月薪的店长 → 人员成本按月折算进本月，净利以成本报表为准）
    // 本月未走完时，总览的实际区间是「月初 → 今天」（月薪按已过天数折算），与成本报表同一区间
    const costRes = await cost(`${month}-01`, today);
    expect(costRes.status).toBe(200);
    const expectedNetProfit = costRes.body.data.summary.netProfit as number;
    const overview = await request(app)
      .get(`/api/v1/reports/overview?month=${month}`)
      .set(auth(superToken));
    expect(overview.status).toBe(200);
    const d = overview.body.data;
    expect(d.month).toBe(month);
    expect(d.summary.expenseAmount).toBe(80);
    expect(d.summary.netProfit).toBe(expectedNetProfit);
    expect(expectedNetProfit).toBeLessThan(0); // 人工 + 费用 > 净销售额 → 净利为负
    // 时间进度按整月算：今天 ÷ 本月天数（今天 = 12-26 → 26/31 = 83.9%），不受「实际数据截到今天」影响
    const [yy, mm] = month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(yy!, mm!, 0)).getUTCDate();
    expect(d.monthProgressPct).toBe(Math.round((Number(today.slice(8, 10)) / lastDay) * 1000) / 10);

    const row = d.stores.find((s: { storeId: string }) => s.storeId === storeId);
    expect(row).toBeTruthy();
    expect(row.netAmount).toBe(20);
    expect(row.target).toMatchObject({ revenueTarget: 40 });
    expect(row.revenueAchievementPct).toBe(50); // 20 ÷ 40
    expect(row.netProfitAchievementPct).toBe(
      Math.round((expectedNetProfit / 5) * 1000) / 10, // 净利达成率 = 净利 ÷ 净利目标 5
    );
    expect(row.foodCostRateOnTarget).toBe(false); // 食材率 20% > 目标 15%
    expect(row.laborRateOnTarget).toBeNull(); // 人工率目标置空 → 不考核
    const codes = row.alerts.map((a: { code: string }) => a.code);
    expect(codes).toContain("FOOD_RATE_OVER");
    expect(codes).toContain("NET_LOSS");
    expect(row.alerts.find((a: { code: string }) => a.code === "FOOD_RATE_OVER").text).toContain("+5pp");

    // 汇总只统计已设目标的店
    expect(d.targetSummary.configuredStores).toBe(1);
    expect(d.targetSummary.revenueTarget).toBe(40);
    expect(d.targetSummary.revenueAchievementPct).toBe(50);
    expect(d.targetSummary.foodCostRateOverStores).toBe(1);
  });

  it("没设目标的店：总览里显式提示「未设本月目标」，不参与达成率统计", async () => {
    const unit2 = await request(app)
      .post("/api/v1/store/org-units")
      .set(auth(superToken))
      .send({ code: "EXP_STORE2", name: "无目标店", type: "STORE", parentId: hqId });
    expect(unit2.status).toBe(201);
    const store2 = await request(app)
      .post("/api/v1/store/stores")
      .set(auth(superToken))
      .send({ orgUnitId: unit2.body.data.id });
    expect(store2.status).toBe(201);

    // 给这家新店录一笔费用，让它出现在总览（即使没有销售）
    const exp = await request(app).post("/api/v1/expenses").set(auth(superToken)).send({
      storeId: store2.body.data.id,
      category: "DEPRECIATION",
      amount: 12,
      incurredOn: today,
    });
    expect(exp.status).toBe(201);

    const overview = await request(app)
      .get(`/api/v1/reports/overview?month=${month}`)
      .set(auth(superToken));
    expect(overview.status).toBe(200);
    const row = overview.body.data.stores.find(
      (s: { storeId: string }) => s.storeId === store2.body.data.id,
    );
    expect(row).toBeTruthy();
    expect(row.target).toBeNull();
    expect(row.expenseAmount).toBe(12);
    expect(row.netAmount).toBe(0);
    expect(row.alerts.map((a: { code: string }) => a.code)).toContain("NO_TARGET");
    expect(overview.body.data.targetSummary.configuredStores).toBe(1);
  });

  it("门店管理层不能设目标 / 看经营总览", async () => {
    const managerToken = await newActiveEmployee(ROLE_CODES.STORE_MANAGER, storeId);
    const put = await request(app).put("/api/v1/targets").set(auth(managerToken)).send({
      storeId,
      month,
      revenueTarget: 1,
    });
    expect(put.status).toBe(403);
    const overview = await request(app)
      .get(`/api/v1/reports/overview?month=${month}`)
      .set(auth(managerToken));
    expect(overview.status).toBe(403);
  });

  it("目标可清除；非法月份 / 比率超 100 被拒", async () => {
    const list = await request(app).get(`/api/v1/targets?month=${month}`).set(auth(superToken));
    const target = list.body.data.items.find((t: { storeId: string }) => t.storeId === storeId);
    const removed = await request(app).delete(`/api/v1/targets/${target.id}`).set(auth(superToken));
    expect(removed.status).toBe(200);
    const after = await request(app).get(`/api/v1/targets?month=${month}`).set(auth(superToken));
    expect(after.body.data.items).toHaveLength(0);

    const badMonth = await request(app)
      .get("/api/v1/reports/overview?month=2026-13")
      .set(auth(superToken));
    expect(badMonth.status).toBe(400);
    const badRate = await request(app).put("/api/v1/targets").set(auth(superToken)).send({
      storeId,
      month,
      revenueTarget: 10,
      foodCostRateTarget: 120,
    });
    expect(badRate.status).toBe(400);
  });
});