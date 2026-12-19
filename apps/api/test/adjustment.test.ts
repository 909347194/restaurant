/**
 * 集成测试：订单售后调整与净额报表。
 * 覆盖状态守卫、金额/数量上限、退菜快照金额、订单详情附带、权限与越店、报表净额口径。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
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
  const phone = `137${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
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

async function newOrder(storeId: string, storeGoodsId: string, quantity: number, pay: boolean) {
  const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
    storeId,
    tableNo: "ADJ01",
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

function adjust(body: Record<string, unknown>, token = superToken) {
  return request(app).post("/api/v1/order-adjustments").set(auth(token)).send(body);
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
  storeAId = await newStore("ADJ_STORE_A", "售后测试A店");
  storeBId = await newStore("ADJ_STORE_B", "售后测试B店");

  const goods = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "ADJ_GOODS",
    name: "售后测试菜",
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

  financeToken = await newActiveEmployee("售后财务", ROLE_CODES.FINANCE);
  managerToken = await newActiveEmployee("售后店长", ROLE_CODES.STORE_MANAGER, storeAId);
  staffToken = await newActiveEmployee("售后员工", ROLE_CODES.STAFF, storeAId);
});

describe("售后调整：状态守卫", () => {
  it("未收款订单不可售后", async () => {
    const order = await newOrder(storeAId, storeGoodsAId, 1, false);
    const res = await adjust({ orderId: order.id, type: "REFUND", amount: 10, reason: "测试未收款" });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain("不允许售后调整");
  });

  it("取消订单不可售后", async () => {
    const order = await newOrder(storeAId, storeGoodsAId, 1, false);
    const cancelled = await request(app)
      .patch(`/api/v1/orders/${order.id}/status`)
      .set(auth(superToken))
      .send({ status: "CANCELLED" });
    expect(cancelled.status).toBe(200);
    const res = await adjust({ orderId: order.id, type: "REFUND", amount: 10, reason: "测试取消单" });
    expect(res.status).toBe(409);
  });

  it("制单中订单可登记退款，订单详情能读到售后记录", async () => {
    const order = await newOrder(storeAId, storeGoodsAId, 1, true);
    const preparing = await request(app)
      .patch(`/api/v1/orders/${order.id}/status`)
      .set(auth(superToken))
      .send({ status: "PREPARING" });
    expect(preparing.status).toBe(200);

    const created = await adjust({
      orderId: order.id,
      type: "REFUND",
      amount: 5,
      reason: "测试制单中退款",
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ type: "REFUND", amount: 5, reason: "测试制单中退款" });

    const detail = await request(app).get(`/api/v1/orders/${order.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.adjustments).toHaveLength(1);
    expect(detail.body.data.adjustments[0].amount).toBe(5);
  });
});

describe("售后调整：金额与数量约束", () => {
  it("累计退款/折扣不能超过订单实收", async () => {
    const order = await newOrder(storeAId, storeGoodsAId, 2, true); // 60 元
    const first = await adjust({ orderId: order.id, type: "REFUND", amount: 40, reason: "测试部分退款" });
    expect(first.status).toBe(201);

    const second = await adjust({ orderId: order.id, type: "DISCOUNT", amount: 30, reason: "测试超额折扣" });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe(ERROR_CODES.CONFLICT);
    expect(second.body.message).toContain("不能超过订单实收");
  });

  it("退菜金额按订单行快照计算，累计数量不能超过订单行数量", async () => {
    const order = await newOrder(storeAId, storeGoodsAId, 2, true); // 单行 2 份，快照金额 60
    const orderItemId = order.items[0].id as string;

    const first = await adjust({
      orderId: order.id,
      type: "RETURN_ITEM",
      reason: "测试退一份",
      items: [{ orderItemId, quantity: 1 }],
    });
    expect(first.status).toBe(201);
    expect(first.body.data.amount).toBe(30);
    expect(first.body.data.items[0]).toMatchObject({ quantity: 1, amount: 30, goodsName: "售后测试菜" });

    const second = await adjust({
      orderId: order.id,
      type: "RETURN_ITEM",
      reason: "测试退第二份",
      items: [{ orderItemId, quantity: 1 }],
    });
    expect(second.status).toBe(201);
    expect(second.body.data.amount).toBe(30);

    const third = await adjust({
      orderId: order.id,
      type: "RETURN_ITEM",
      reason: "测试超额退菜",
      items: [{ orderItemId, quantity: 1 }],
    });
    expect(third.status).toBe(409);
    expect(third.body.message).toContain("可退数量不足");
  });

  it("退菜不可由前端传金额；退款不可带退菜明细", async () => {
    const order = await newOrder(storeAId, storeGoodsAId, 1, true);
    const withAmount = await adjust({
      orderId: order.id,
      type: "RETURN_ITEM",
      amount: 1,
      reason: "测试非法金额",
      items: [{ orderItemId: order.items[0].id, quantity: 1 }],
    });
    expect(withAmount.status).toBe(400);

    const withItems = await adjust({
      orderId: order.id,
      type: "REFUND",
      amount: 1,
      reason: "测试非法明细",
      items: [{ orderItemId: order.items[0].id, quantity: 1 }],
    });
    expect(withItems.status).toBe(400);
  });
});

describe("售后调整：权限与数据范围", () => {
  it("财务可登记与查询；店长可在本店现场登记售后（收银线通道），但列表页与普通员工仍 403，未登录 401", async () => {
    const order = await newOrder(storeBId, storeGoodsBId, 1, true);
    const created = await adjust(
      { orderId: order.id, type: "DISCOUNT", amount: 3, reason: "测试财务折扣" },
      financeToken,
    );
    expect(created.status).toBe(201);

    const list = await request(app)
      .get("/api/v1/order-adjustments?storeId=" + storeBId)
      .set(auth(financeToken));
    expect(list.status).toBe(200);
    expect(list.body.data.list.some((a: { id: string }) => a.id === created.body.data.id)).toBe(true);

    // 收银线（店长/经理，pos:cashier:write）可在本店现场登记售后
    const managerOrder = await newOrder(storeAId, storeGoodsAId, 1, true);
    const managerCreate = await adjust(
      { orderId: managerOrder.id, type: "REFUND", amount: 1, reason: "测试店长现场退款" },
      managerToken,
    );
    expect(managerCreate.status).toBe(201);
    // 但数据范围仍限本店：店长（A 店）不能给 B 店订单登记售后
    const managerCrossStore = await adjust(
      { orderId: order.id, type: "REFUND", amount: 1, reason: "测试店长越店" },
      managerToken,
    );
    expect(managerCrossStore.status).toBe(403);
    // 列表页仍是财务/超管门槛（PAGE_ACCESS.orderAdjustments）
    const managerList = await request(app).get("/api/v1/order-adjustments").set(auth(managerToken));
    expect(managerList.status).toBe(403);
    const staffCreate = await adjust(
      { orderId: order.id, type: "REFUND", amount: 1, reason: "测试员工越权" },
      staffToken,
    );
    expect(staffCreate.status).toBe(403);
    const staffList = await request(app).get("/api/v1/order-adjustments").set(auth(staffToken));
    expect(staffList.status).toBe(403);
    const anonymous = await request(app).get("/api/v1/order-adjustments");
    expect(anonymous.status).toBe(401);
  });
});

describe("售后调整：报表净额", () => {
  it("退款按登记时间计入区间，净销售额 = 原始销售额 - 退款/退菜 - 折扣", async () => {
    const before = await request(app)
      .get(`/api/v1/reports/sales?storeId=${storeAId}`)
      .set(auth(financeToken));
    expect(before.status).toBe(200);

    const order = await newOrder(storeAId, storeGoodsAId, 2, true); // +60
    const created = await adjust(
      { orderId: order.id, type: "REFUND", amount: 20, reason: "测试净额退款" },
      financeToken,
    );
    expect(created.status).toBe(201);

    const after = await request(app)
      .get(`/api/v1/reports/sales?storeId=${storeAId}`)
      .set(auth(financeToken));
    expect(after.status).toBe(200);
    const b = before.body.data.summary;
    const a = after.body.data.summary;
    expect(a.totalAmount).toBe(b.totalAmount + 60);
    expect(a.refundAmount).toBe(b.refundAmount + 20);
    expect(a.discountAmount).toBe(b.discountAmount);
    expect(a.netAmount).toBe(Math.round((a.totalAmount - a.refundAmount - a.discountAmount) * 100) / 100);
  });
});
