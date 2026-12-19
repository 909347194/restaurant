/**
 * 集成测试：门店资金日报（真实订单 + 售后调整，按北京自然日与门店聚合）。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ROLE_CODES,
  type FundsDailyDetailsReport,
  type FundsDailyReport,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
const FIXED_DAY = "2026-06-15";
const beijingToday = (): string => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
let seq = 0;
let superToken = "";
let financeToken = "";
let managerToken = "";
let staffToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let storeGoodsAId = "";
let storeGoodsBId = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newActiveEmployee(name: string, role: string, storeId?: string): Promise<string> {
  seq += 1;
  const phone = `136${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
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
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: "Init@123456",
    newPassword: "Active@123456",
  });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
}

async function newPaidOrder(storeId: string, storeGoodsId: string, quantity = 1, pay = true) {
  const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId,
    tableNo: "DAY01",
    items: [{ storeGoodsId, quantity }],
  });
  expect(created.status).toBe(201);
  const order = created.body.data;
  if (pay) {
    const paid = await request(app)
      .post(`/api/v1/orders/${order.id}/pay`)
      .set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: order.totalAmount });
    expect(paid.status).toBe(200);
  }
  return order;
}

async function moveOrderTime(id: string, createdAt: string): Promise<void> {
  await pool.query("UPDATE orders SET created_at = $1, order_no = $2 WHERE id = $3", [
    createdAt,
    `SO-D${id.replace(/-/g, "").slice(0, 20)}`,
    id,
  ]);
}

async function addAdjustment(orderId: string, type: "REFUND" | "DISCOUNT", amount: number) {
  const res = await request(app).post("/api/v1/order-adjustments").set(auth(superToken)).send({
    orderId,
    type,
    amount,
    reason: "资金日报测试",
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function daily(query = "", token = financeToken): Promise<FundsDailyReport> {
  const res = await request(app).get(`/api/v1/reports/funds-daily${query}`).set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data as FundsDailyReport;
}

async function dailyDetails(
  query: string,
  token = financeToken,
): Promise<FundsDailyDetailsReport> {
  const res = await request(app)
    .get(`/api/v1/reports/funds-daily/details${query}`)
    .set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data as FundsDailyDetailsReport;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_adjustment_items, order_adjustments, order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken)).send({
      code,
      name,
      type: "STORE",
      parentId: hqId,
    });
    expect(unit.status).toBe(201);
    const store = await request(app).post("/api/v1/store/stores").set(auth(superToken)).send({
      orgUnitId: unit.body.data.id,
    });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("DAY_STORE_A", "日报测试A店");
  storeBId = await newStore("DAY_STORE_B", "日报测试B店");

  const goods = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "DAY_GOODS",
    name: "日报测试菜",
    pricingType: "FIXED",
    unit: "份",
    guidePrice: 30,
    minPrice: 25,
    maxPrice: 35,
  });
  expect(goods.status).toBe(201);
  const goodsId = goods.body.data.id as string;

  for (const [storeId, target] of [
    [storeAId, "a"],
    [storeBId, "b"],
  ] as const) {
    const sg = await request(app).post(`/api/v1/store/stores/${storeId}/goods`).set(auth(superToken)).send({
      goodsId,
      price: 30,
    });
    expect(sg.status).toBe(201);
    if (target === "a") storeGoodsAId = sg.body.data.id as string;
    else storeGoodsBId = sg.body.data.id as string;
  }

  financeToken = await newActiveEmployee("日报财务", ROLE_CODES.FINANCE);
  managerToken = await newActiveEmployee("日报店长", ROLE_CODES.STORE_MANAGER, storeAId);
  staffToken = await newActiveEmployee("日报员工", ROLE_CODES.STAFF, storeAId);
});

describe("资金日报：权限与数据范围", () => {
  it("财务/超管可跨店，店长仅本店，指定他店 403，普通员工 403，未登录 401", async () => {
    await newPaidOrder(storeAId, storeGoodsAId);
    await newPaidOrder(storeBId, storeGoodsBId);

    const finance = await daily();
    const ids = finance.rows.map((r) => r.storeId);
    expect(ids).toEqual(expect.arrayContaining([storeAId, storeBId]));

    const manager = await daily("", managerToken);
    expect(manager.rows.length).toBeGreaterThan(0);
    expect(manager.rows.every((r) => r.storeId === storeAId)).toBe(true);

    const cross = await request(app)
      .get(`/api/v1/reports/funds-daily?storeId=${storeBId}`)
      .set(auth(managerToken));
    expect(cross.status).toBe(403);

    const staff = await request(app).get("/api/v1/reports/funds-daily").set(auth(staffToken));
    expect(staff.status).toBe(403);

    const anonymous = await request(app).get("/api/v1/reports/funds-daily");
    expect(anonymous.status).toBe(401);
  });

  it("日期格式错误与日期反序返回 400", async () => {
    const badFormat = await request(app)
      .get("/api/v1/reports/funds-daily?startDate=2026/06/15")
      .set(auth(financeToken));
    expect(badFormat.status).toBe(400);

    const reversed = await request(app)
      .get("/api/v1/reports/funds-daily?startDate=2026-06-16&endDate=2026-06-15")
      .set(auth(financeToken));
    expect(reversed.status).toBe(400);
    expect(reversed.body.message).toContain("开始日期不能晚于结束日期");

    // 正则通过但日历上不存在的日期必须被拒，否则 JS 会静默规整成 3 月 2 日
    const fakeDate = await request(app)
      .get("/api/v1/reports/funds-daily?startDate=2026-02-30")
      .set(auth(financeToken));
    expect(fakeDate.status).toBe(400);
    expect(fakeDate.body.message).toContain("日期不存在");

    const tooWide = await request(app)
      .get("/api/v1/reports/funds-daily?startDate=2024-01-01&endDate=2026-06-15")
      .set(auth(financeToken));
    expect(tooWide.status).toBe(400);
    expect(tooWide.body.message).toContain("366 天");
  });
});

describe("资金日报：真实口径", () => {
  it("未收款与取消单不计入订单数与销售额", async () => {
    const before = await daily(`?storeId=${storeAId}`);
    await newPaidOrder(storeAId, storeGoodsAId, 1, false);
    const cancelled = await newPaidOrder(storeAId, storeGoodsAId, 1, false);
    const cancelRes = await request(app)
      .patch(`/api/v1/orders/${cancelled.id}/status`)
      .set(auth(superToken))
      .send({ status: "CANCELLED" });
    expect(cancelRes.status).toBe(200);

    const after = await daily(`?storeId=${storeAId}`);
    expect(after.summary.orderCount).toBe(before.summary.orderCount);
    expect(after.summary.grossAmount).toBe(before.summary.grossAmount);
  });

  it("退款/退菜与折扣进入对应字段，净额公式正确", async () => {
    const before = await daily(`?storeId=${storeAId}`);
    const order = await newPaidOrder(storeAId, storeGoodsAId, 2); // 60
    await addAdjustment(order.id, "REFUND", 20);
    await addAdjustment(order.id, "DISCOUNT", 10);

    const after = await daily(`?storeId=${storeAId}`);
    expect(after.summary.grossAmount).toBe(before.summary.grossAmount + 60);
    expect(after.summary.refundAmount).toBe(before.summary.refundAmount + 20);
    expect(after.summary.discountAmount).toBe(before.summary.discountAmount + 10);
    expect(after.summary.adjustmentCount).toBe(before.summary.adjustmentCount + 2);
    expect(after.summary.netAmount).toBe(
      Math.round((after.summary.grossAmount - after.summary.refundAmount - after.summary.discountAmount) * 100) / 100,
    );
  });

  it("只有调整没有当天销售的门店仍保留，净额可如实为负", async () => {
    const before = await daily(`?storeId=${storeAId}`);
    const order = await newPaidOrder(storeAId, storeGoodsAId, 1);
    await addAdjustment(order.id, "REFUND", 15);
    // 把订单移到很久以前：调整登记日仍在今天，销售不在今天
    await moveOrderTime(order.id, "2020-01-01T12:00:00.000Z");

    const after = await daily(`?storeId=${storeAId}`);
    expect(after.summary.grossAmount).toBe(before.summary.grossAmount);
    expect(after.summary.refundAmount).toBe(before.summary.refundAmount + 15);
    expect(after.summary.netAmount).toBe(
      Math.round((after.summary.grossAmount - after.summary.refundAmount - after.summary.discountAmount) * 100) / 100,
    );
  });

  it("按北京自然日归日：UTC 属前一天但北京已当天，计入北京日", async () => {
    const order = await newPaidOrder(storeAId, storeGoodsAId, 1);
    // 北京 2026-06-15 04:00 = UTC 2026-06-14 20:00
    await moveOrderTime(order.id, "2026-06-14T20:00:00.000Z");

    const report = await daily(`?storeId=${storeAId}&startDate=${FIXED_DAY}&endDate=${FIXED_DAY}`);
    expect(report.rows.some((r) => r.date === FIXED_DAY && r.storeId === storeAId)).toBe(true);
    expect(report.rows.some((r) => r.date === "2026-06-14" && r.storeId === storeAId)).toBe(false);
  });
});

describe("资金日报依据：权限与口径", () => {
  it("依据接口沿用权限与数据范围，日期格式错误返回 400", async () => {
    const today = beijingToday();
    const own = await dailyDetails(`?date=${today}&storeId=${storeAId}`, managerToken);
    expect(own.rows.every((r) => r.storeId === storeAId)).toBe(true);

    const cross = await request(app)
      .get(`/api/v1/reports/funds-daily/details?date=${today}&storeId=${storeBId}`)
      .set(auth(managerToken));
    expect(cross.status).toBe(403);

    const staff = await request(app)
      .get(`/api/v1/reports/funds-daily/details?date=${today}`)
      .set(auth(staffToken));
    expect(staff.status).toBe(403);

    const anonymous = await request(app).get(
      `/api/v1/reports/funds-daily/details?date=${today}`,
    );
    expect(anonymous.status).toBe(401);

    const badDate = await request(app)
      .get("/api/v1/reports/funds-daily/details?date=2026/06/15")
      .set(auth(financeToken));
    expect(badDate.status).toBe(400);
  });

  it("依据明细包含订单与调整，净影响和汇总与日报行一致", async () => {
    const today = beijingToday();
    const order = await newPaidOrder(storeAId, storeGoodsAId, 2); // 60
    const refundId = await addAdjustment(order.id, "REFUND", 20);
    const discountId = await addAdjustment(order.id, "DISCOUNT", 10);
    const unpaid = await newPaidOrder(storeAId, storeGoodsAId, 1, false);

    const details = await dailyDetails(`?date=${today}&storeId=${storeAId}`);
    const orderRow = details.rows.find((r) => r.kind === "ORDER" && r.orderId === order.id);
    expect(orderRow).toMatchObject({
      orderNo: order.orderNo,
      status: "PAID",
      amount: 60,
      netEffect: 60,
      paymentMethod: "CASH",
      paidByName: expect.any(String),
      receivedAmount: 60,
      changeAmount: 0,
    });
    expect(details.rows.some((r) => r.kind === "ORDER" && r.orderId === unpaid.id)).toBe(false);

    const refundRow = details.rows.find((r) => r.id === refundId);
    expect(refundRow).toMatchObject({
      kind: "ADJUSTMENT",
      adjustmentType: "REFUND",
      amount: 20,
      netEffect: -20,
    });
    const discountRow = details.rows.find((r) => r.id === discountId);
    expect(discountRow).toMatchObject({
      kind: "ADJUSTMENT",
      adjustmentType: "DISCOUNT",
      amount: 10,
      netEffect: -10,
    });

    const report = await daily(`?storeId=${storeAId}&startDate=${today}&endDate=${today}`);
    const target = report.rows.find((r) => r.date === today && r.storeId === storeAId);
    expect(details.summary).toEqual({
      orderCount: target?.orderCount ?? 0,
      grossAmount: target?.grossAmount ?? 0,
      refundAmount: target?.refundAmount ?? 0,
      discountAmount: target?.discountAmount ?? 0,
      netAmount: target?.netAmount ?? 0,
      adjustmentCount: target?.adjustmentCount ?? 0,
    });
  });
});
