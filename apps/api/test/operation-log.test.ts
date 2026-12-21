/**
 * 集成测试：通用操作日志（审计留痕）。
 * 覆盖：改价 / 沽清售罄 / 取消订单 / 免单 / 权限配置变更 五类动作的写入点 +
 *       查询接口（数据范围过滤、按动作/对象/时间筛选、按门店隔离）+ 写门槛（非法标志 400、无写接口）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_CODES, beijingBizDate } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let sgA: string;
let sgB: string;
let goodsId = "";
let managerAToken = "";
let managerBToken = "";
let staffAToken = "";
let orderA: string;
let orderA2: string;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(
  employeeNo: string,
  password: string,
  client?: "web" | "desktop-cashier",
): Promise<string> {
  // client=desktop-cashier 模拟收银台桌面端登录会话（门店菜品写接口的来源硬拦认这个标记）
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ employeeNo, password, ...(client ? { client } : {}) });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId: string | null): Promise<string> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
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
  // 桌面端会话：改价 / 沽清在收银台（店长工作台 / POS）完成，带来源标记
  return login(employeeNo, "Active@123456", "desktop-cashier");
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

async function attachGoods(storeId: string): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function createOrder(storeId: string, storeGoodsId: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/orders")
    .set(auth(superToken))
    .send({ storeId, items: [{ storeGoodsId, quantity: 1 }] });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function payOrder(orderId: string): Promise<void> {
  const res = await request(app)
    .post(`/api/v1/orders/${orderId}/pay`)
    .set(auth(superToken))
    .send({ paymentMethod: "CASH", receivedAmount: 999 });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE operation_logs, order_adjustments, order_items, orders,
       store_goods, goods_scope, goods, categories, stores, org_closure, org_units,
       refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("OLOG_A", "日志测试A店");
  storeBId = await newStore("OLOG_B", "日志测试B店");

  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "OLOG_G1",
      name: "日志测试菜",
      category: "测试",
      guidePrice: 30,
      minPrice: 20,
      maxPrice: 50,
    });
  expect(goods.status).toBe(201);
  goodsId = goods.body.data.id as string;
  sgA = await attachGoods(storeAId);
  sgB = await attachGoods(storeBId);

  managerAToken = await activeEmployee("日志经理A", ROLE_CODES.STORE_MANAGER, storeAId);
  managerBToken = await activeEmployee("日志经理B", ROLE_CODES.STORE_MANAGER, storeBId);
  staffAToken = await activeEmployee("日志员工A", ROLE_CODES.STAFF, storeAId);

  orderA = await createOrder(storeAId, sgA);
  orderA2 = await createOrder(storeAId, sgA);
});

describe("操作日志写入点：改价 / 沽清售罄", () => {
  it("改价写入 PRICE_CHANGE（before/after 价格）", async () => {
    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${sgA}`)
      .set(auth(managerAToken))
      .send({ price: 35 });
    expect(res.status).toBe(200);

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "PRICE_CHANGE" })
      .set(auth(superToken));
    expect(logs.status).toBe(200);
    const hit = logs.body.data.list.find(
      (l: { targetId: string }) => l.targetId === sgA,
    );
    expect(hit).toBeTruthy();
    expect(JSON.parse(hit.before)).toEqual({ price: 30 });
    expect(JSON.parse(hit.after)).toEqual({ price: 35 });
    expect(hit.targetLabel).toBe("日志测试菜");
  });

  it("相同价格不改价则不重复写日志", async () => {
    const before = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "PRICE_CHANGE" })
      .set(auth(superToken));
    const countBefore = before.body.data.total as number;

    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${sgA}`)
      .set(auth(managerAToken))
      .send({ price: 35 });
    expect(res.status).toBe(200);

    const after = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "PRICE_CHANGE" })
      .set(auth(superToken));
    expect(after.body.data.total).toBe(countBefore);
  });

  it("沽清（ON_SALE→SOLD_OUT）写入 ITEM_STATUS_CHANGE", async () => {
    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${sgA}`)
      .set(auth(managerAToken))
      .send({ status: "SOLD_OUT" });
    expect(res.status).toBe(200);

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "ITEM_STATUS_CHANGE" })
      .set(auth(superToken));
    expect(logs.status).toBe(200);
    const hit = logs.body.data.list.find((l: { targetId: string }) => l.targetId === sgA);
    expect(hit).toBeTruthy();
    expect(JSON.parse(hit.before)).toEqual({ status: "ON_SALE" });
    expect(JSON.parse(hit.after)).toEqual({ status: "SOLD_OUT" });

    // 恢复在售，供其它用例使用
    const restore = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${sgA}`)
      .set(auth(managerAToken))
      .send({ status: "ON_SALE" });
    expect(restore.status).toBe(200);
  });

  it("顾客/员工无写权限（员工改价 403 且不产生日志）", async () => {
    const before = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "PRICE_CHANGE" })
      .set(auth(superToken));
    const countBefore = before.body.data.total as number;

    const res = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/goods/${sgA}`)
      .set(auth(staffAToken))
      .send({ price: 40 });
    expect(res.status).toBe(403);

    const after = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "PRICE_CHANGE" })
      .set(auth(superToken));
    expect(after.body.data.total).toBe(countBefore);
  });
});

describe("操作日志写入点：取消订单", () => {
  it("取消 CREATED 订单写入 ORDER_CANCEL（含原因）", async () => {
    const res = await request(app)
      .patch(`/api/v1/orders/${orderA}/status`)
      .set(auth(managerAToken))
      .send({ status: "CANCELLED", reason: "顾客临时不走" });
    expect(res.status).toBe(200);

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "ORDER_CANCEL", targetId: orderA })
      .set(auth(superToken));
    expect(logs.status).toBe(200);
    expect(logs.body.data.list).toHaveLength(1);
    const hit = logs.body.data.list[0];
    expect(hit.targetLabel).toBeTruthy();
    expect(hit.reason).toBe("顾客临时不走");
    expect(JSON.parse(hit.after)).toEqual({ status: "CANCELLED" });
  });
});

describe("操作日志写入点：免单（折扣覆盖整单）", () => {
  it("登记全额折扣写入 COMP", async () => {
    // 先收款：免单在售后调整上登记，需订单已收款
    const created = await createOrder(storeAId, sgA);
    await payOrder(created);
    const order = await request(app).get(`/api/v1/orders/${created}`).set(auth(superToken));
    const totalAmount = order.body.data.totalAmount as number;

    const res = await request(app)
      .post("/api/v1/order-adjustments")
      .set(auth(superToken))
      .send({ orderId: created, type: "DISCOUNT", amount: totalAmount, reason: "店长请客" });
    expect(res.status).toBe(201);

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "COMP", targetId: created })
      .set(auth(superToken));
    expect(logs.status).toBe(200);
    expect(logs.body.data.list).toHaveLength(1);
    expect(logs.body.data.list[0].reason).toBe("店长请客");
  });

  it("部分折扣不记免单", async () => {
    const created = await createOrder(storeAId, sgA);
    await payOrder(created);
    const order = await request(app).get(`/api/v1/orders/${created}`).set(auth(superToken));
    const totalAmount = order.body.data.totalAmount as number;
    if (totalAmount <= 1) return; // 金额过小跳过

    const res = await request(app)
      .post("/api/v1/order-adjustments")
      .set(auth(superToken))
      .send({ orderId: created, type: "DISCOUNT", amount: 1, reason: "抹零" });
    expect(res.status).toBe(201);

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, action: "COMP", targetId: created })
      .set(auth(superToken));
    expect(logs.body.data.total).toBe(0);
  });
});

describe("操作日志写入点：权限配置变更", () => {
  it("改角色权限写入 RBAC_CONFIG_CHANGE（总部级，storeId 为空）", async () => {
    const res = await request(app)
      .put(`/api/v1/rbac/roles/${ROLE_CODES.STAFF}/permissions`)
      .set(auth(superToken))
      .send({ permissions: [PERMISSIONS.POS_FLOOR_WRITE] });
    expect(res.status).toBe(200);
    await request(app).post("/api/v1/rbac/reset").set(auth(superToken));

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "RBAC_CONFIG_CHANGE" })
      .set(auth(superToken));
    expect(logs.status).toBe(200);
    expect(logs.body.data.total).toBeGreaterThanOrEqual(2);
    const hit = logs.body.data.list[0];
    expect(hit.storeId).toBeNull();
    expect(hit.targetType).toBe("RBAC");
  });
});

describe("操作日志写入点：切换门店（切店确认后由服务端留痕）", () => {
  it("店长不能留痕越店切换：目标店不在 scope 直接 403", async () => {
    const res = await request(app)
      .post("/api/v1/operation-logs/store-switch")
      .set(auth(managerAToken))
      .send({ fromStoreId: storeAId, toStoreId: storeBId });
    expect(res.status).toBe(403);
  });

  it("同店切换不产生噪音日志", async () => {
    const before = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "STORE_SWITCH", pageSize: 100 })
      .set(auth(superToken));
    const beforeCount = before.body.data.total as number;
    const res = await request(app)
      .post("/api/v1/operation-logs/store-switch")
      .set(auth(superToken))
      .send({ fromStoreId: storeAId, toStoreId: storeAId });
    expect(res.status).toBe(200);
    const after = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "STORE_SWITCH", pageSize: 100 })
      .set(auth(superToken));
    expect(after.body.data.total).toBe(beforeCount);
  });

  it("超管跨店切店写入 STORE_SWITCH，before/after 与操作人正确", async () => {
    const res = await request(app)
      .post("/api/v1/operation-logs/store-switch")
      .set(auth(superToken))
      .send({ fromStoreId: storeAId, toStoreId: storeBId });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.recorded).toBe(true);

    const logs = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "STORE_SWITCH", targetId: storeBId, pageSize: 100 })
      .set(auth(superToken));
    expect(logs.status).toBe(200);
    const row = logs.body.data.list.find(
      (l: { action: string }) => l.action === "STORE_SWITCH",
    );
    expect(row).toBeDefined();
    expect(row.targetType).toBe("STORE");
    expect(row.operatorName).toBe("超级管理员");
    expect(JSON.parse(row.before).storeId).toBe(storeAId);
    expect(JSON.parse(row.after).storeId).toBe(storeBId);
  });
});

describe("操作日志查询：数据范围与筛选", () => {
  it("A 店店长只看本店日志，看不到 B 店", async () => {
    const res = await request(app)
      .get("/api/v1/operation-logs")
      .query({ pageSize: 100 })
      .set(auth(managerAToken));
    expect(res.status).toBe(200);
    const list = res.body.data.list as Array<{ storeId: string | null }>;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((l) => l.storeId === storeAId)).toBe(true);
  });

  it("A 店店长查 B 店日志被拒（403/空）", async () => {
    const res = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeBId })
      .set(auth(managerAToken));
    expect([403, 200]).toContain(res.status);
    if (res.status === 200) expect(res.body.data.list).toHaveLength(0);
  });

  it("按时间区间过滤：今天能查到，明天查不到", async () => {
    const today = beijingBizDate();
    const found = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, from: today, to: today, pageSize: 100 })
      .set(auth(superToken));
    expect(found.status).toBe(200);
    expect(found.body.data.total).toBeGreaterThan(0);

    const future = await request(app)
      .get("/api/v1/operation-logs")
      .query({ storeId: storeAId, from: "2099-01-01", to: "2099-01-02" })
      .set(auth(superToken));
    expect(future.status).toBe(200);
    expect(future.body.data.total).toBe(0);
  });

  it("非法 action 过滤参数 400", async () => {
    const res = await request(app)
      .get("/api/v1/operation-logs")
      .query({ action: "NOT_A_REAL_ACTION" })
      .set(auth(superToken));
    expect(res.status).toBe(400);
  });

  it("日志无写接口：POST 返回 404", async () => {
    const res = await request(app)
      .post("/api/v1/operation-logs")
      .set(auth(superToken))
      .send({});
    expect(res.status).toBe(404);
  });

  it("超管跨店可见全部门店日志", async () => {
    const res = await request(app)
      .get("/api/v1/operation-logs")
      .query({ pageSize: 100 })
      .set(auth(superToken));
    expect(res.status).toBe(200);
    const storeIds = new Set(res.body.data.list.map((l: { storeId: string | null }) => l.storeId));
    expect(storeIds.has(storeAId)).toBe(true);
  });
});

afterAll(async () => {
  await pool.query("TRUNCATE TABLE operation_logs RESTART IDENTITY CASCADE");
});
