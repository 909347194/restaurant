/**
 * 集成测试：财务跨店报表（权限 / 营收口径 / 快照分组 / 时间边界）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, type SalesReport } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
const GOODS_NAME = "报表测试菜";
const FIXED_DAY = "2026-06-15";

let superToken = "";
let financeToken = "";
let chefToken = "";
let managerToken = "";
let staffToken = "";
let storeAId = "";
let storeBId = "";
let storeGoodsAId = "";
let storeGoodsBId = "";
let goodsAId = "";

function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

/** 建员工 → 首次登录改初始密码 → 用新密码登录，拿到可访问业务接口的令牌。 */
async function newActiveEmployee(input: {
  name: string;
  roles: string[];
  storeId?: string;
  initialPassword: string;
  newPassword: string;
}): Promise<string> {
  const phone = `139${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name: input.name, phone, roles: input.roles,
    ...(input.storeId ? { storeId: input.storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: 8000,
    initialPassword: input.initialPassword,
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, input.initialPassword);
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: input.initialPassword, newPassword: input.newPassword,
  });
  expect(changed.status).toBe(200);
  return login(employeeNo, input.newPassword);
}

async function sales(query = "", token = financeToken): Promise<SalesReport> {
  const res = await request(app).get(`/api/v1/reports/sales${query}`).set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data as SalesReport;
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

/** 测试改单的 createdAt 到历史日期；同时改单号，避免占用当日序号导致后续下单撞唯一约束。 */
async function moveOrderTime(id: string, createdAt: string): Promise<void> {
  await pool.query("UPDATE orders SET created_at = $1, order_no = $2 WHERE id = $3", [
    createdAt,
    `SO-T${id.replace(/-/g, "").slice(0, 20)}`,
    id,
  ]);
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hq.id });
    expect(unit.status).toBe(201);
    const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("RPT_STORE_A", "报表测试A店");
  storeBId = await newStore("RPT_STORE_B", "报表测试B店");

  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "RPT_GOODS", name: GOODS_NAME, pricingType: "FIXED", unit: "份",
    guidePrice: 30, minPrice: 25, maxPrice: 35,
  });
  expect(g.status).toBe(201);
  goodsAId = g.body.data.id as string;

  for (const [storeId, key] of [[storeAId, "a"], [storeBId, "b"]] as const) {
    const sg = await request(app).post(`/api/v1/store/stores/${storeId}/goods`).set(auth(superToken))
      .send({ goodsId: goodsAId, price: 30 });
    expect(sg.status).toBe(201);
    if (key === "a") storeGoodsAId = sg.body.data.id as string;
    else storeGoodsBId = sg.body.data.id as string;
  }

  financeToken = await newActiveEmployee({
    name: "财务报表", roles: [ROLE_CODES.FINANCE],
    initialPassword: "Finance@123", newPassword: "NewFin@123",
  });
  chefToken = await newActiveEmployee({
    name: "报表后厨", roles: [ROLE_CODES.HEAD_CHEF], storeId: storeAId,
    initialPassword: "Chef@123456", newPassword: "NewChef@123",
  });
  managerToken = await newActiveEmployee({
    name: "报表店长", roles: [ROLE_CODES.STORE_MANAGER], storeId: storeAId,
    initialPassword: "Manager@123", newPassword: "NewMgr@123",
  });
  staffToken = await newActiveEmployee({
    name: "报表员工", roles: [ROLE_CODES.STAFF], storeId: storeAId,
    initialPassword: "Staff@123456", newPassword: "NewStaff@123",
  });
});

describe("报表：权限", () => {
  it("财务与超管可跨店读取，指定单店只返回该店", async () => {
    await newPaidOrder(storeAId, storeGoodsAId);
    await newPaidOrder(storeBId, storeGoodsBId);

    const finance = await request(app).get("/api/v1/reports/sales").set(auth(financeToken));
    expect(finance.status).toBe(200);
    const ids = (finance.body.data.byStore as Array<{ storeId: string }>).map((s) => s.storeId);
    expect(ids).toEqual(expect.arrayContaining([storeAId, storeBId]));

    const admin = await request(app).get("/api/v1/reports/sales").set(auth(superToken));
    expect(admin.status).toBe(200);

    const one = await sales(`?storeId=${storeAId}`);
    expect(one.byStore.length).toBe(1);
    expect(one.byStore[0]!.storeId).toBe(storeAId);
  });

  it("门店管理层可读本店报表（只含本店）；指定他店 403；普通员工 403；未登录 401", async () => {
    await newPaidOrder(storeAId, storeGoodsAId);

    // 厨师长 / 店长：自动按组织子树锁定本店，看不到 B 店
    for (const token of [chefToken, managerToken]) {
      const own = await sales("", token);
      expect(own.byStore.length).toBeGreaterThan(0);
      expect(own.byStore.every((s) => s.storeId === storeAId)).toBe(true);
      expect(own.byStore.some((s) => s.storeId === storeBId)).toBe(false);
    }
    // 显式指定本店允许
    const ownExplicit = await sales(`?storeId=${storeAId}`, chefToken);
    expect(ownExplicit.byStore.length).toBe(1);
    expect(ownExplicit.byStore[0]!.storeId).toBe(storeAId);

    // 越店、普通员工、未登录
    const cross = await request(app)
      .get(`/api/v1/reports/sales?storeId=${storeBId}`)
      .set(auth(managerToken));
    expect(cross.status).toBe(403);
    const staff = await request(app).get("/api/v1/reports/sales").set(auth(staffToken));
    expect(staff.status).toBe(403);
    const anonymous = await request(app).get("/api/v1/reports/sales");
    expect(anonymous.status).toBe(401);
  });

  it("指定不可见门店 → 403，不退化成查全部", async () => {
    const res = await request(app)
      .get("/api/v1/reports/sales?storeId=00000000-0000-4000-8000-000000000000")
      .set(auth(financeToken));
    expect(res.status).toBe(403);
  });

  it("日期格式错误 → 400（message 承载错误）", async () => {
    const res = await request(app).get("/api/v1/reports/sales?startDate=2026/06/15").set(auth(financeToken));
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("YYYY-MM-DD");
  });

  it("开始日期晚于结束日期 → 400，不静默返回空报表", async () => {
    const res = await request(app)
      .get("/api/v1/reports/sales?startDate=2026-06-16&endDate=2026-06-15")
      .set(auth(financeToken));
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("开始日期不能晚于结束日期");
  });
});

describe("报表：营收口径", () => {
  it("未收款单与取消单不计入营收与订单数", async () => {
    const before = await sales();
    await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
    });
    const cancelled = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
    });
    expect(cancelled.status).toBe(201);
    const cancelRes = await request(app)
      .patch(`/api/v1/orders/${cancelled.body.data.id}/status`)
      .set(auth(superToken)).send({ status: "CANCELLED" });
    expect(cancelRes.status).toBe(200);

    const after = await sales();
    expect(after.summary.totalAmount).toBe(before.summary.totalAmount);
    expect(after.summary.orderCount).toBe(before.summary.orderCount);
  });

  it("客单价 = 营收 / 已收款订单数，保留两位", async () => {
    const report = await sales(`?storeId=${storeAId}`);
    expect(report.summary.averageOrderAmount)
      .toBe(Math.round((report.summary.totalAmount / report.summary.orderCount) * 100) / 100);
  });
});

describe("报表：快照分组", () => {
  it("商品排行按 (下单快照名,单位) 分组，总部改名后报表仍显示原名", async () => {
    const before = await sales();
    await newPaidOrder(storeAId, storeGoodsAId, 2);
    await request(app).patch(`/api/v1/store/goods/${goodsAId}`).set(auth(superToken)).send({ name: "改名后的菜" });

    const after = await sales();
    const snapshot = after.byGoods.find((g) => g.goodsName === GOODS_NAME && g.unit === "份");
    expect(snapshot).toBeDefined();
    expect(snapshot!.quantity).toBe((before.byGoods.find((g) => g.goodsName === GOODS_NAME)?.quantity ?? 0) + 2);
    expect(after.byGoods.some((g) => g.goodsName === "改名后的菜")).toBe(false);
  });
});

describe("报表：时间边界", () => {
  it("日期两端包含：改单的 createdAt 落在当天计入，落在次日零点不计入", async () => {
    const id = await newPaidOrder(storeAId, storeGoodsAId);
    await moveOrderTime(id, `${FIXED_DAY}T12:00:00.000Z`);

    const inDay = await sales(`?startDate=${FIXED_DAY}&endDate=${FIXED_DAY}`);
    const outDay = await sales(`?startDate=2026-06-16&endDate=2026-06-16`);
    const counts = inDay.byStore.map((s) => s.storeId);
    expect(counts).toContain(storeAId);
    expect(outDay.byStore.some((s) => s.storeId === storeAId)).toBe(false);

    // 排他上界：恰好落在次日零点也不算进前一天
    await moveOrderTime(id, "2026-06-16T00:00:00.000Z");
    const boundary = await sales(`?startDate=${FIXED_DAY}&endDate=${FIXED_DAY}`);
    expect(boundary.byStore.some((s) => s.storeId === storeAId)).toBe(false);
  });

  it("按北京自然日切分：UTC 属前一天但北京已当天的订单计入当天", async () => {
    const id = await newPaidOrder(storeAId, storeGoodsAId);
    // 北京 2026-06-15 04:00 = UTC 2026-06-14 20:00，按 UTC 切分会错算到 06-14
    await moveOrderTime(id, "2026-06-14T20:00:00.000Z");
    const report = await sales(`?startDate=${FIXED_DAY}&endDate=${FIXED_DAY}`);
    expect(report.byStore.some((s) => s.storeId === storeAId)).toBe(true);
  });
});

describe("报表：趋势粒度", () => {
  it("趋势按日聚合，label 为 YYYY-MM-DD，且与汇总口径一致", async () => {
    const id = await newPaidOrder(storeBId, storeGoodsBId);
    await moveOrderTime(id, `${FIXED_DAY}T12:00:00.000Z`);
    const report = await sales(`?startDate=${FIXED_DAY}&endDate=${FIXED_DAY}&granularity=DAY`);
    expect(report.granularity).toBe("DAY");
    const point = report.trend.find((p) => p.label === FIXED_DAY);
    expect(point).toBeDefined();
    expect(point!.orderCount).toBeGreaterThanOrEqual(1);
    // 趋势金额合计 = 汇总金额（同一批订单）
    const trendSum = report.trend.reduce((s, p) => s + p.totalAmount, 0);
    expect(Math.round(trendSum)).toBe(Math.round(report.summary.totalAmount));
  });

  it("按月聚合 label 为 YYYY-MM；不传粒度时按跨度自动推断", async () => {
    const monthly = await sales(`?startDate=2026-06-01&endDate=2026-06-30&granularity=MONTH&storeId=${storeBId}`);
    expect(monthly.granularity).toBe("MONTH");
    expect(monthly.trend.every((p) => /^\d{4}-\d{2}$/.test(p.label))).toBe(true);

    // 跨度仍远大于 62 天以触发「按月」推断，同时落在 366 天查询上限内
    const autoWide = await sales(`?startDate=2025-07-01&endDate=2026-06-30&storeId=${storeBId}`);
    expect(autoWide.granularity).toBe("MONTH");
    const autoNarrow = await sales(`?startDate=${FIXED_DAY}&endDate=${FIXED_DAY}&storeId=${storeBId}`);
    expect(autoNarrow.granularity).toBe("DAY");
  });

  it("按北京时区分桶：UTC 属前一天但北京已当天，落在北京日桶", async () => {
    const id = await newPaidOrder(storeBId, storeGoodsBId);
    await moveOrderTime(id, "2026-06-14T20:00:00.000Z"); // 北京 06-15 04:00
    const report = await sales(`?startDate=${FIXED_DAY}&endDate=${FIXED_DAY}&granularity=DAY&storeId=${storeBId}`);
    expect(report.trend.some((p) => p.label === FIXED_DAY)).toBe(true);
    expect(report.trend.some((p) => p.label === "2026-06-14")).toBe(false);
  });
});
