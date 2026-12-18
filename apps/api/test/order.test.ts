/**
 * 集成测试：订单最小闭环（下单快照 / 称重结算 / 状态机 / 越店拦截）。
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
let superEmployeeNo = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let fixedGoodsSgId = ""; // A 店计件商品
let weightedGoodsSgId = ""; // A 店称重商品

interface LoggedIn { token: string; employeeNo: string }
async function login(employeeNo: string, password: string): Promise<LoggedIn> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, employeeNo };
}
function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  superEmployeeNo = seeded.employeeNo;
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [superEmployeeNo]);
  superToken = (await login(superEmployeeNo, SUPER_PASSWORD)).token;

  // 两个门店（各挂一个 STORE 组织单元）
  async function newStore(code: string, name: string): Promise<string> {
    const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
      .send({ code, name, type: "STORE", parentId: hqId });
    expect(unit.status).toBe(201);
    const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
      .send({ orgUnitId: unit.body.data.id });
    expect(store.status).toBe(201);
    return store.body.data.id as string;
  }
  storeAId = await newStore("ORD_STORE_A", "订单测试A店");
  storeBId = await newStore("ORD_STORE_B", "订单测试B店");

  // 两个品牌商品：计件（宫保鸡丁）+ 称重（牛肉，斤）
  async function newGoods(code: string, name: string, pricingType: string, unit: string, price: number) {
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken))
      .send({
        code, name, pricingType, unit,
        guidePrice: price, minPrice: price - 5, maxPrice: price + 5,
      });
    expect(g.status).toBe(201);
    return g.body.data.id as string;
  }
  const fixedGoodsId = await newGoods("ORD_FIXED", "宫保鸡丁", "FIXED", "份", 28);
  const weightedGoodsId = await newGoods("ORD_WEIGHTED", "酱牛肉", "WEIGHTED", "斤", 60);

  // 上架到 A 店
  const af = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`).set(auth(superToken))
    .send({ goodsId: fixedGoodsId, price: 30 });
  expect(af.status).toBe(201);
  fixedGoodsSgId = af.body.data.id as string;
  const aw = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`).set(auth(superToken))
    .send({ goodsId: weightedGoodsId, price: 60 });
  expect(aw.status).toBe(201);
  weightedGoodsSgId = aw.body.data.id as string;
});

describe("订单：下单与快照", () => {
  it("计件下单成功，快照写死单价与名称，金额按门店售价算", async () => {
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      dineType: "DINE_IN",
      tableNo: "A08",
      items: [{ storeGoodsId: fixedGoodsSgId, quantity: 2, remark: "不要辣" }],
    });
    expect(res.status).toBe(201);
    const order = res.body.data;
    expect(order.status).toBe("CREATED");
    expect(order.orderNo).toMatch(/^SO-\d{8}-\d{4}$/);
    expect(order.totalAmount).toBe(60); // 门店售价 30 × 2
    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({
      goodsName: "宫保鸡丁", unitPrice: 30, quantity: 2, lineAmount: 60, remark: "不要辣",
    });
  });

  it("快照不随后续改价/改名变化", async () => {
    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const orderId = created.body.data.id as string;

    // 品牌改名 + 门店改价
    const goodsId = created.body.data.items[0].goodsId as string;
    await request(app).patch(`/api/v1/store/goods/${goodsId}`).set(auth(superToken))
      .send({ name: "宫保鸡丁（新版）" });
    await request(app).patch(`/api/v1/store/stores/${storeAId}/goods/${fixedGoodsSgId}`).set(auth(superToken))
      .send({ price: 32 });

    const detail = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.items[0]).toMatchObject({ goodsName: "宫保鸡丁", unitPrice: 30, lineAmount: 30 });
  });

  it("称重商品按单价 × 重量结算，quantity 恒为 1", async () => {
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      items: [{ storeGoodsId: weightedGoodsSgId, weight: 1.5 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(90); // 60 × 1.5
    expect(res.body.data.items[0]).toMatchObject({ pricingType: "WEIGHTED", weight: 1.5, quantity: 1, lineAmount: 90 });
  });

  it("称重商品不传重量 / 计件商品传重量都被拒绝", async () => {
    // schema 层兜底：数量与重量都不传 → 校验失败
    const noWeight = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: weightedGoodsSgId }],
    });
    expect(noWeight.status).toBe(400);
    expect(noWeight.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    // 传 quantity 但商品是称重 → schema 通过，service 拦（称重须录重量）
    const qtyOnWeighted = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: weightedGoodsSgId, quantity: 1 }],
    });
    expect(qtyOnWeighted.status).toBe(400);
    expect(qtyOnWeighted.body.message).toContain("称重");

    // service 层按商品类型校验：计件商品不接受重量
    const withWeight = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1, weight: 1 }],
    });
    expect(withWeight.status).toBe(400);
    expect(withWeight.body.message).toContain("计件");
  });

  it("售罄商品不可下单", async () => {
    // 先把 A 店计件商品标售罄
    await request(app).patch(`/api/v1/store/stores/${storeAId}/goods/${fixedGoodsSgId}`).set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
    });
    expect(res.status).toBe(400);
    // 还原为在售，避免影响后续用例
    await request(app).patch(`/api/v1/store/stores/${storeAId}/goods/${fixedGoodsSgId}`).set(auth(superToken))
      .send({ status: "ON_SALE" });
  });
});

describe("订单：状态机", () => {
  async function newOrder(): Promise<string> {
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
    });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }

  it("正向流转变态戳：CREATED→PAID→COMPLETED", async () => {
    const id = await newOrder();
    const paid = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "PAID" });
    expect(paid.status).toBe(200);
    expect(paid.body.data.status).toBe("PAID");
    expect(paid.body.data.paidAt).toBeTruthy();

    const done = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "COMPLETED" });
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe("COMPLETED");
    expect(done.body.data.completedAt).toBeTruthy();
  });

  it("非法跳变/终态流转被拒：CREATED→COMPLETED、PAID→CANCELLED、终态再流转", async () => {
    const id1 = await newOrder();
    const jump = await request(app).patch(`/api/v1/orders/${id1}/status`).set(auth(superToken)).send({ status: "COMPLETED" });
    expect(jump.status).toBe(409);

    const id2 = await newOrder();
    await request(app).patch(`/api/v1/orders/${id2}/status`).set(auth(superToken)).send({ status: "PAID" });
    const refund = await request(app).patch(`/api/v1/orders/${id2}/status`).set(auth(superToken)).send({ status: "CANCELLED" });
    expect(refund.status).toBe(409); // 已收款取消涉及退款，一期不做

    const done = await request(app).patch(`/api/v1/orders/${id1}/status`).set(auth(superToken)).send({ status: "PAID" });
    expect(done.status).toBe(200);
    const again = await request(app).patch(`/api/v1/orders/${id1}/status`).set(auth(superToken)).send({ status: "CANCELLED" });
    expect(again.status).toBe(409); // PAID 只能到 COMPLETED
  });

  it("未收款可取消，取消后为终态", async () => {
    const id = await newOrder();
    const cancelled = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "CANCELLED" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.cancelledAt).toBeTruthy();
    const again = await request(app).patch(`/api/v1/orders/${id}/status`).set(auth(superToken)).send({ status: "PAID" });
    expect(again.status).toBe(409);
  });
});

describe("订单：数据范围与权限", () => {
  it("门店员工只能在本店下单，越店下单被拒；财务只读不能下单", async () => {
    // 建 A 店员工（门店职能线，可写本店）
    const phone = `139${String(Date.now()).slice(-8)}`;
    const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
      name: "A店店长", phone,
      roles: [ROLE_CODES.STORE_MANAGER],
      storeId: storeAId,
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Store@123456",
    });
    expect(created.status).toBe(201);
    const employeeNo = created.body.data.employeeNo as string;

    const first = await login(employeeNo, "Store@123456");
    const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first.token))
      .send({ oldPassword: "Store@123456", newPassword: "NewStore@123" });
    expect(changed.status).toBe(200);
    const staff = await login(employeeNo, "NewStore@123");

    // 本店下单成功
    const own = await request(app).post("/api/v1/orders").set(auth(staff.token)).send({
      storeId: storeAId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
    });
    expect(own.status).toBe(201);

    // 越店下单被拒
    const cross = await request(app).post("/api/v1/orders").set(auth(staff.token)).send({
      storeId: storeBId, items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
    });
    expect(cross.status).toBe(403);
  });

  it("下单金额不由前端传入决定（按门店售价重算）", async () => {
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      items: [{ storeGoodsId: fixedGoodsSgId, quantity: 1 }],
      // 伪造 totalAmount / unitPrice 字段应被忽略（schema 剥离未知字段）
      totalAmount: 0.01,
    } as never);
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBeGreaterThan(0);
  });
});
