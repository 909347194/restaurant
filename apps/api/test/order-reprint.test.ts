/**
 * 集成测试：收银台订单检索（下单时间区间过滤）与订单级补打（结账单 / 后厨单）。
 *
 * 覆盖：
 * - GET /orders 的 createdFrom/createdTo 半开区间在服务端分页过滤（不是端上筛首页），非法时间 400；
 * - POST /orders/:id/reprint-ticket：
 *   · 待收款单不可补打结账单（409，引导去预结单），可补打后厨单；
 *   · 已收款单补打结账单：新任务、固定 1 份（不跟门店 receiptCopies=2）、票面 isReprint=true 且 openDrawer=false；
 *     每次调用都新建任务（不做已打印去重），bizNo 沿用原单号便于按单查任务；
 *   · 已取消单两种补打都 409；
 *   · 无可用设备时明确 400，不静默成功；
 *   · 权限：收银写（经理）可补打，普通员工 403；跨店店长 403（门店范围由 scope 收口）。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  PRINT_BIZ_TYPE,
  PRINT_CONTENT_DEFAULTS,
  PRINT_PRINTER_KIND,
  PRINT_TEMPLATE_IDS,
  ROLE_CODES,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}
async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name: `${name}组织`, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}
async function activeEmployee(
  name: string,
  roles: string[],
  storeId: string,
  password: string,
): Promise<string> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name,
    phone,
    roles,
    storeId,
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
    .send({ oldPassword: "Init@123456", newPassword: password });
  expect(changed.status).toBe(200);
  return login(employeeNo, password);
}
async function newPrinter(storeId: string, code: string, kind: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/print/printers")
    .set(auth(superToken))
    .send({
      storeId,
      code,
      name: `${code}-设备`,
      kind,
      host: "192.168.1.60",
      port: 9100,
      clientId: "POS-REPRINT-01",
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function newGoodsForStore(storeId: string, code: string, name: string, price: number): Promise<string> {
  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code,
      name,
      pricingType: "FIXED",
      unit: "份",
      guidePrice: price,
      minPrice: price - 5,
      maxPrice: price + 5,
    });
  expect(goods.status).toBe(201);
  const onSale = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goods.body.data.id, price });
  expect(onSale.status).toBe(201);
  return onSale.body.data.id as string;
}
async function newOrder(storeGoodsId: string, token: string): Promise<{ id: string; orderNo: string }> {
  const res = await request(app)
    .post("/api/v1/orders")
    .set(auth(token))
    .send({ storeId, items: [{ storeGoodsId, quantity: 1 }] });
  expect(res.status).toBe(201);
  return { id: res.body.data.id as string, orderNo: res.body.data.orderNo as string };
}
function reprint(orderId: string, type: "RECEIPT" | "KITCHEN", token = cashierToken) {
  return request(app)
    .post(`/api/v1/orders/${orderId}/reprint-ticket`)
    .set(auth(token))
    .send({ type });
}
async function tasksByBizNo(bizNo: string): Promise<Array<Record<string, any>>> {
  const res = await request(app)
    .get("/api/v1/print/tasks")
    .query({ storeId, bizNo, pageSize: 100 })
    .set(auth(superToken));
  expect(res.status).toBe(200);
  return res.body.data.list as Array<Record<string, any>>;
}
async function saveSettings(patch: Record<string, unknown>): Promise<void> {
  const res = await request(app)
    .put("/api/v1/print/settings")
    .set(auth(superToken))
    .send({ storeId, ...PRINT_CONTENT_DEFAULTS, ...patch });
  expect(res.status).toBe(200);
}

let storeId = "";
let otherStoreId = "";
let frontId = "";
let kitchenId = "";
let sgId = "";
let cashierToken = "";
let waiterToken = "";
let otherStoreManagerToken = "";
let reviewerEmployeeNo = "";

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_routing_rules, print_task_events, print_tasks, print_printers, print_settings,
       order_adjustment_items, order_adjustments, order_items, orders, store_goods, goods_scope, goods, categories,
       stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeId = await newStore("RP_A", "补打测试A店");
  otherStoreId = await newStore("RP_B", "补打测试B店");
  frontId = await newPrinter(storeId, "RP-A-FRONT", PRINT_PRINTER_KIND.FRONT);
  kitchenId = await newPrinter(storeId, "RP-A-KITCHEN", PRINT_PRINTER_KIND.KITCHEN);
  sgId = await newGoodsForStore(storeId, "RP_G_COLD", "拍黄瓜", 28);

  cashierToken = await activeEmployee("补打收银", [ROLE_CODES.MANAGER], storeId, "Cashier@123456");
  waiterToken = await activeEmployee("补打服务员", [ROLE_CODES.STAFF], storeId, "Waiter@123456");
  otherStoreManagerToken = await activeEmployee(
    "补打B店店长",
    [ROLE_CODES.STORE_MANAGER],
    otherStoreId,
    "ManagerB@123456",
  );
  const reviewer = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: "补打复核店长",
      phone: `139${String(Date.now()).slice(-8)}`,
      roles: [ROLE_CODES.STORE_MANAGER],
      storeId,
      hireDate: "2026-01-01",
      monthlySalary: 8000,
      initialPassword: "Init@123456",
    });
  expect(reviewer.status).toBe(201);
  reviewerEmployeeNo = reviewer.body.data.employeeNo as string;
  const pinSet = await request(app)
    .post(`/api/v1/employees/${reviewer.body.data.id}/fund-pin`)
    .set(auth(superToken))
    .send({ pin: "4321" });
  expect(pinSet.status).toBe(200);
});

describe("订单检索：下单时间区间过滤", () => {
  it("createdFrom/createdTo 半开区间在服务端过滤；关键字按单号/桌号匹配；非法时间 400", async () => {
    const order = await newOrder(sgId, cashierToken);
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();

    const future = await request(app)
      .get("/api/v1/orders")
      .query({ storeId, createdFrom: iso(now + 3600_000), createdTo: iso(now + 7200_000), pageSize: 20 })
      .set(auth(cashierToken));
    expect(future.status).toBe(200);
    expect(future.body.data.total).toBe(0);

    const cover = await request(app)
      .get("/api/v1/orders")
      .query({ storeId, createdFrom: iso(now - 3600_000), createdTo: iso(now + 3600_000), pageSize: 20 })
      .set(auth(cashierToken));
    expect(cover.status).toBe(200);
    expect(cover.body.data.total).toBe(1);
    expect(cover.body.data.list[0].orderNo).toBe(order.orderNo);

    const byKeyword = await request(app)
      .get("/api/v1/orders")
      .query({ storeId, keyword: order.orderNo })
      .set(auth(cashierToken));
    expect(byKeyword.status).toBe(200);
    expect(byKeyword.body.data.total).toBe(1);

    const none = await request(app)
      .get("/api/v1/orders")
      .query({ storeId, keyword: "不存在的单号" })
      .set(auth(cashierToken));
    expect(none.status).toBe(200);
    expect(none.body.data.total).toBe(0);

    const bad = await request(app)
      .get("/api/v1/orders")
      .query({ storeId, createdFrom: "not-a-date" })
      .set(auth(cashierToken));
    expect(bad.status).toBe(400);
  });
});

describe("订单级补打：结账单 / 后厨单", () => {
  it("待收款单：结账单 409 引导预结单；后厨单可补打（新任务、标注补打）；员工 403、跨店 403", async () => {
    const order = await newOrder(sgId, cashierToken);

    const receipt = await reprint(order.id, "RECEIPT");
    expect(receipt.status).toBe(409);
    expect(JSON.stringify(receipt.body)).toContain("预结单");

    const kitchen = await reprint(order.id, "KITCHEN");
    expect(kitchen.status).toBe(200);
    expect(kitchen.body.data.taskNo).toBeTruthy();
    const reprintTask = (await tasksByBizNo(order.orderNo)).find((t) => t.taskNo === kitchen.body.data.taskNo);
    expect(reprintTask).toBeTruthy();
    expect(reprintTask).toMatchObject({
      bizType: PRINT_BIZ_TYPE.KITCHEN,
      templateId: PRINT_TEMPLATE_IDS.KITCHEN,
      printerId: kitchenId,
    });
    expect(reprintTask!.payload).toMatchObject({ isReprint: true });
    expect(reprintTask!.payload.items[0]).toMatchObject({ name: "拍黄瓜", qty: 1 });
    expect(reprintTask!.payload.openDrawer).toBeUndefined();

    const forbidden = await reprint(order.id, "KITCHEN", waiterToken);
    expect(forbidden.status).toBe(403);
    const crossStore = await reprint(order.id, "KITCHEN", otherStoreManagerToken);
    expect(crossStore.status).toBe(403);
  });

  it("已收款单：补打结账单不跟门店份数（固定 1 份）、标注补打且不开钱箱；每次调用都新出一张", async () => {
    // 门店结账单默认 2 份：自动收款会出 2 张；补打只出 1 张
    await saveSettings({ receiptCopies: 2 });
    const order = await newOrder(sgId, cashierToken);
    const paid = await request(app)
      .post(`/api/v1/orders/${order.id}/pay`)
      .set(auth(cashierToken))
      .send({ paymentMethod: "CASH", receivedAmount: 100 });
    expect(paid.status).toBe(200);
    const autoReceipts = (await tasksByBizNo(order.orderNo)).filter(
      (t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT && t.payload?.isReprint !== true,
    );
    expect(autoReceipts).toHaveLength(2);

    const first = await reprint(order.id, "RECEIPT");
    expect(first.status).toBe(200);
    const afterFirst = (await tasksByBizNo(order.orderNo)).filter(
      (t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT && t.payload?.isReprint === true,
    );
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({
      templateId: PRINT_TEMPLATE_IDS.RECEIPT,
      printerId: frontId,
    });
    expect(afterFirst[0]!.payload).toMatchObject({
      isReprint: true,
      openDrawer: false,
      orderNo: order.orderNo,
      totalAmount: 28,
      paidAmount: 100,
      changeAmount: 72,
      payMethodLabel: "现金",
      operatorName: "补打收银",
    });

    const second = await reprint(order.id, "RECEIPT");
    expect(second.status).toBe(200);
    expect(second.body.data.taskNo).not.toBe(first.body.data.taskNo);
    const afterSecond = (await tasksByBizNo(order.orderNo)).filter(
      (t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT && t.payload?.isReprint === true,
    );
    expect(afterSecond).toHaveLength(2);
  });

  it("已取消单：结账单与后厨单都拒绝 409", async () => {
    const order = await newOrder(sgId, cashierToken);
    const cancelled = await request(app)
      .patch(`/api/v1/orders/${order.id}/status`)
      .set(auth(cashierToken))
      .send({
        status: "CANCELLED",
        reason: "补打测试取消",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      });
    expect(cancelled.status).toBe(200);

    for (const type of ["RECEIPT", "KITCHEN"] as const) {
      const res = await reprint(order.id, type);
      expect(res.status).toBe(409);
      expect(JSON.stringify(res.body)).toContain("已取消");
    }
  });

  it("无可用设备时明确 400，不静默成功", async () => {
    const disabled = await request(app)
      .patch(`/api/v1/print/printers/${kitchenId}`)
      .set(auth(superToken))
      .send({ id: kitchenId, status: "DISABLED" });
    expect(disabled.status).toBe(200);
    const order = await newOrder(sgId, cashierToken);
    const res = await reprint(order.id, "KITCHEN");
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("后厨打印机");
  });
});