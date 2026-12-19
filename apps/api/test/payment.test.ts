/**
 * 集成测试：收款审计。
 * 重点不是「能收款」，而是证明审计字段被强制写入、旧的无审计入口被堵死。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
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
let managerToken = "";
let financeToken = "";
let superEmployeeNo = "";
let storeAId = "";
let storeBId = "";
let storeGoodsAId = "";
let storeGoodsBId = "";
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newActiveEmployee(
  name: string,
  role: string,
  storeId?: string,
): Promise<string> {
  seq += 1;
  const phone = `137${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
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
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
}

async function newOrder(
  storeId = storeAId,
  storeGoodsId = storeGoodsAId,
): Promise<{ id: string; total: number }> {
  const created = await request(app)
    .post("/api/v1/orders")
    .set(auth(superToken))
    .send({ storeId, items: [{ storeGoodsId, quantity: 1 }] });
  expect(created.status).toBe(201);
  return { id: created.body.data.id as string, total: created.body.data.totalAmount as number };
}

async function pay(orderId: string, token = superToken, receivedAmount = 100) {
  return request(app)
    .post(`/api/v1/orders/${orderId}/pay`)
    .set(auth(token))
    .send({ paymentMethod: "CASH", receivedAmount });
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_adjustment_items, order_adjustments, order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  superEmployeeNo = seeded.employeeNo;
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    superEmployeeNo,
  ]);
  superToken = await login(superEmployeeNo, SUPER_PASSWORD);

  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app)
      .post("/api/v1/store/org-units")
      .set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hq.id });
    expect(unit.status).toBe(201);
    const store = await request(app)
      .post("/api/v1/store/stores")
      .set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("PAY_STORE_A", "收款测试A店");
  storeBId = await newStore("PAY_STORE_B", "收款测试B店");

  const g = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "PAY_FIXED",
      name: "收款测试菜",
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 30,
      minPrice: 20,
      maxPrice: 40,
    });
  expect(g.status).toBe(201);
  const sgA = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: g.body.data.id, price: 30 });
  expect(sgA.status).toBe(201);
  storeGoodsAId = sgA.body.data.id as string;
  const sgB = await request(app)
    .post(`/api/v1/store/stores/${storeBId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: g.body.data.id, price: 30 });
  expect(sgB.status).toBe(201);
  storeGoodsBId = sgB.body.data.id as string;

  managerToken = await newActiveEmployee("A店店长", ROLE_CODES.STORE_MANAGER, storeAId);
  financeToken = await newActiveEmployee("总部财务", ROLE_CODES.FINANCE);
});

describe("收款审计：字段与金额口径", () => {
  it("现金收款写全审计字段，找零由服务端按订单金额计算", async () => {
    const order = await newOrder();
    const res = await pay(order.id, superToken, 100);
    expect(res.status).toBe(200);
    const paid = res.body.data;
    expect(paid.status).toBe("PAID");
    expect(paid.paidAt).toBeTruthy();
    expect(paid.paymentMethod).toBe("CASH");
    expect(paid.paidBy).toBeTruthy();
    expect(paid.paidByName).toBeTruthy();
    expect(paid.receivedAmount).toBe(100);
    expect(paid.changeAmount).toBe(Math.round((100 - order.total) * 100) / 100);

    const detail = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.paidByName).toBe(paid.paidByName);
  });

  it("实收低于订单金额被拒，订单仍是待收款", async () => {
    const order = await newOrder();
    const res = await pay(order.id, superToken, order.total - 1);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("不得低于");

    const detail = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set(auth(superToken));
    expect(detail.body.data.status).toBe("CREATED");
    expect(detail.body.data.paidBy).toBeNull();
  });

  it("非现金支付找零为 0，前端传 changeAmount 不被采信", async () => {
    const order = await newOrder();
    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/pay`)
      .set(auth(superToken))
      .send({ paymentMethod: "WECHAT", receivedAmount: order.total, changeAmount: 999999 });
    expect(res.status).toBe(200);
    expect(res.body.data.paymentMethod).toBe("WECHAT");
    expect(res.body.data.changeAmount).toBe(0);
  });

  it("非法支付方式被拒", async () => {
    const order = await newOrder();
    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/pay`)
      .set(auth(superToken))
      .send({ paymentMethod: "BITCOIN", receivedAmount: 100 });
    expect(res.status).toBe(400);
  });
});

describe("收款审计：堵住无审计入口", () => {
  it("通用状态接口传 PAID 被拒，订单不产生任何审计字段", async () => {
    const order = await newOrder();
    const res = await request(app)
      .patch(`/api/v1/orders/${order.id}/status`)
      .set(auth(superToken))
      .send({ status: "PAID" });
    // schema 层就把 PAID 从通用接口的枚举里摘掉了，不会走到 service 的业务提示
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    const detail = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set(auth(superToken));
    expect(detail.body.data.status).toBe("CREATED");
    expect(detail.body.data.paymentMethod).toBeNull();
  });

  it("重复收款被拒：行锁 + 状态守卫保证一单只收一次", async () => {
    const order = await newOrder();
    expect((await pay(order.id)).status).toBe(200);
    const again = await pay(order.id);
    expect(again.status).toBe(409);
  });

  it("已取消订单不可收款", async () => {
    const order = await newOrder();
    const cancelled = await request(app)
      .patch(`/api/v1/orders/${order.id}/status`)
      .set(auth(superToken))
      .send({ status: "CANCELLED" });
    expect(cancelled.status).toBe(200);
    expect((await pay(order.id)).status).toBe(409);
  });
});

describe("收款审计：权限与数据范围", () => {
  it("门店员工只收本店订单，收款人姓名按收款时快照", async () => {
    const own = await newOrder(storeAId, storeGoodsAId);
    const ok = await pay(own.id, managerToken, 100);
    expect(ok.status).toBe(200);
    expect(ok.body.data.paidByName).toBe("A店店长");

    const other = await newOrder(storeBId, storeGoodsBId);
    expect((await pay(other.id, managerToken, 100)).status).toBe(403);
  });

  it("财务只读，不能收款", async () => {
    const order = await newOrder();
    expect((await pay(order.id, financeToken, 100)).status).toBe(403);
  });

  it("未登录不能收款", async () => {
    const order = await newOrder();
    const res = await request(app)
      .post(`/api/v1/orders/${order.id}/pay`)
      .send({ paymentMethod: "CASH", receivedAmount: 100 });
    expect(res.status).toBe(401);
  });
});
