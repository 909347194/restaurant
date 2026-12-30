/**
 * 集成测试：门店视角收银链路优化（2026-12-20）
 * 1. 门店级「出单时机」：默认 ON_ORDER 落单即出后厨单、收款只补结账单；ON_PAY 落单不出纸、收款同出；
 *    中途切开关不双打；字段级权限（店长/经理可改、员工/财务/越店 403）。
 * 2. 未收款订单行级退菜（划菜）：部分退/累计退/称重仅整行/退完自动取消；有效应收同步；小票按有效数量金额打印；
 *    操作日志 ORDER_ITEM_VOID 留痕。
 * 3. 已收款订单售后退菜（收银线通道）：店长/经理可现场登记，员工 403；划菜后的行按有效量可退；累计不超实收。
 * 4. 结账后加菜：SETTLED → OPEN 重新开台（幂等、留痕），加菜后须重新收款结账；CLOSED 不可重开。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { PRINT_BIZ_TYPE, PRINT_TEMPLATE_IDS, ROLE_CODES, type RoleCode } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let seq = 0;
let superToken = "";
let financeToken = "";
let managerA = "";
let cashierA = "";
let staffA = "";
let managerB = "";
let reviewerEmployeeNo = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let fixedSgA = "";
let weightedSgA = "";
let fixedSgB = "";
let kitchenPrinterA = "";
let frontPrinterA = "";
let tableAId = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newActiveEmployee(
  name: string,
  roles: RoleCode[],
  storeId?: string,
): Promise<string> {
  seq += 1;
  const phone = `135${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles,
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

async function newPrinter(storeId: string, code: string, kind: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/print/printers")
    .set(auth(superToken))
    .send({
      storeId,
      code,
      name: `${code}-设备`,
      kind,
      host: "192.168.1.50",
      port: 9100,
      clientId: "POS-OPS-01",
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function tasksByBizNo(storeId: string, bizNo: string): Promise<Array<Record<string, any>>> {
  const res = await request(app)
    .get("/api/v1/print/tasks")
    .query({ storeId, bizNo, pageSize: 50 })
    .set(auth(superToken));
  expect(res.status).toBe(200);
  return res.body.data.list as Array<Record<string, any>>;
}

async function createOrder(
  body: Record<string, unknown>,
  token = staffA,
  storeId = storeAId,
): Promise<Record<string, any>> {
  const res = await request(app)
    .post("/api/v1/orders")
    .set(auth(token))
    .send({ storeId, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
}

async function payOrder(
  orderId: string,
  receivedAmount: number,
  token = managerA,
  method = "CASH",
) {
  return request(app)
    .post(`/api/v1/orders/${orderId}/pay`)
    .set(auth(token))
    .send({ paymentMethod: method, receivedAmount });
}

function voidItem(orderId: string, itemId: string, body: Record<string, unknown>, token = staffA) {
  const { skipApprover, ...rest } = body;
  const payload = skipApprover
    ? rest
    : { approver: { employeeNo: reviewerEmployeeNo, pin: "4321" }, ...rest };
  return request(app)
    .post(`/api/v1/orders/${orderId}/items/${itemId}/void`)
    .set(auth(token))
    .send(payload);
}

function adjust(body: Record<string, unknown>, token = managerA) {
  return request(app).post("/api/v1/order-adjustments").set(auth(token)).send(body);
}

async function switchTiming(storeId: string, timing: string, token: string) {
  return request(app)
    .patch(`/api/v1/store/stores/${storeId}`)
    .set(auth(token))
    .send({ kitchenPrintTiming: timing });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE operation_logs, print_task_events, print_tasks, print_printers,
       order_adjustment_items, order_adjustments, order_items, orders, table_sessions, dining_tables,
       store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees
       RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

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
  storeAId = await newStore("OPS_STORE_A", "门店视角A店");
  storeBId = await newStore("OPS_STORE_B", "门店视角B店");

  async function newGoods(
    code: string,
    name: string,
    pricingType: string,
    unit: string,
    price: number,
  ) {
    const g = await request(app)
      .post("/api/v1/store/goods")
      .set(auth(superToken))
      .send({
        code,
        name,
        pricingType,
        unit,
        guidePrice: price,
        minPrice: price - 5,
        maxPrice: price + 5,
      });
    expect(g.status).toBe(201);
    return g.body.data.id as string;
  }
  const fixedGoodsId = await newGoods("OPS_FIXED", "宫保鸡丁", "FIXED", "份", 28);
  const weightedGoodsId = await newGoods("OPS_WEIGHTED", "酱牛肉", "WEIGHTED", "斤", 60);

  async function putOnSale(storeId: string, goodsId: string, price: number): Promise<string> {
    const res = await request(app)
      .post(`/api/v1/store/stores/${storeId}/goods`)
      .set(auth(superToken))
      .send({ goodsId, price });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }
  fixedSgA = await putOnSale(storeAId, fixedGoodsId, 30);
  weightedSgA = await putOnSale(storeAId, weightedGoodsId, 60);
  fixedSgB = await putOnSale(storeBId, fixedGoodsId, 30);

  frontPrinterA = await newPrinter(storeAId, "OPS-A-FRONT", "FRONT");
  kitchenPrinterA = await newPrinter(storeAId, "OPS-A-KITCHEN", "KITCHEN");

  const table = await request(app)
    .post(`/api/v1/store/stores/${storeAId}/tables`)
    .set(auth(superToken))
    .send({ name: "A01", zone: "大厅", capacity: 4 });
  expect(table.status).toBe(201);
  tableAId = table.body.data.id as string;

  financeToken = await newActiveEmployee("运营财务", [ROLE_CODES.FINANCE]);
  managerA = await newActiveEmployee("运营店长", [ROLE_CODES.STORE_MANAGER], storeAId);
  cashierA = await newActiveEmployee("运营经理", [ROLE_CODES.MANAGER], storeAId);
  staffA = await newActiveEmployee("运营员工", [ROLE_CODES.STAFF], storeAId);
  managerB = await newActiveEmployee("B店店长", [ROLE_CODES.STORE_MANAGER], storeBId);

  // 退菜复核人（不能与操作人相同）：独立店长 + 资金 PIN
  const reviewer = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: "退菜复核店长",
      phone: `139${String(Date.now()).slice(-8)}`,
      roles: [ROLE_CODES.STORE_MANAGER],
      storeId: storeAId,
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

describe("门店出单时机（门店级开关）", () => {
  it("默认 ON_ORDER：落单即出后厨单；收款只补结账单，不重复出厨单", async () => {
    const storeRes = await request(app).get(`/api/v1/store/stores/${storeAId}`).set(auth(managerA));
    expect(storeRes.status).toBe(200);
    expect(storeRes.body.data.kitchenPrintTiming).toBe("ON_ORDER");

    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      remark: "少盐",
      items: [
        { storeGoodsId: fixedSgA, quantity: 2, remark: "不要辣" },
        { storeGoodsId: weightedSgA, weight: 1.5 },
      ],
    });
    expect(order.totalAmount).toBe(150); // 30×2 + 60×1.5

    // 落单即出后厨单 + 压桌单（前台）：1 张 KITCHEN、1 张 TABLE、无 RECEIPT
    let tasks = await tasksByBizNo(storeAId, order.orderNo);
    expect(tasks).toHaveLength(2);
    expect(tasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN)).toHaveLength(1);
    expect(tasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.TABLE)).toHaveLength(1);
    const kitchen = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN)!;
    expect(kitchen.bizType).toBe(PRINT_BIZ_TYPE.KITCHEN);
    expect(kitchen.printerId).toBe(kitchenPrinterA);
    expect(kitchen.templateId).toBe(PRINT_TEMPLATE_IDS.KITCHEN);
    expect(kitchen.operatorName).toBe("运营员工");
    expect(kitchen.payload).toMatchObject({
      tableNo: "A01",
      orderNo: order.orderNo,
      remark: "少盐",
    });
    const printed = kitchen.payload.items as Array<Record<string, any>>;
    expect(printed).toHaveLength(2);
    expect(printed[0]).toMatchObject({ name: "宫保鸡丁", qty: 2, amount: 60, remark: "不要辣" });
    expect(printed[1]).toMatchObject({ name: "酱牛肉", qty: 1.5, amount: 90, spec: "斤" });

    // 收款：只补出结账单，后厨单不重复
    const paid = await payOrder(order.id, 200);
    expect(paid.status).toBe(200);
    tasks = await tasksByBizNo(storeAId, order.orderNo);
    expect(tasks).toHaveLength(3);
    expect(tasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN)).toHaveLength(1);
    const receipt = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT)!;
    expect(receipt.printerId).toBe(frontPrinterA);
    expect(receipt.templateId).toBe(PRINT_TEMPLATE_IDS.RECEIPT);
    expect(receipt.payload).toMatchObject({
      totalAmount: 150,
      paidAmount: 200,
      changeAmount: 50,
      operatorName: "运营店长",
    });
  });

  it("店长/经理可切 ON_PAY，员工/财务/越店 403；ON_PAY 落单不出纸、收款同时出厨单与结账单", async () => {
    expect((await switchTiming(storeAId, "ON_PAY", staffA)).status).toBe(403);
    expect((await switchTiming(storeAId, "ON_PAY", financeToken)).status).toBe(403);
    expect((await switchTiming(storeAId, "ON_PAY", managerB)).status).toBe(403);

    const byManager = await switchTiming(storeAId, "ON_PAY", managerA);
    expect(byManager.status).toBe(200);
    expect(byManager.body.data.kitchenPrintTiming).toBe("ON_PAY");

    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
    });
    expect(await tasksByBizNo(storeAId, order.orderNo)).toHaveLength(0);

    const paid = await payOrder(order.id, 30, cashierA);
    expect(paid.status).toBe(200);
    const tasks = await tasksByBizNo(storeAId, order.orderNo);
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.bizType).sort()).toEqual(
      [PRINT_BIZ_TYPE.KITCHEN, PRINT_BIZ_TYPE.RECEIPT].sort(),
    );
  });

  it("落单后中途把 ON_ORDER 切成 ON_PAY：收款不会双打后厨单", async () => {
    expect((await switchTiming(storeAId, "ON_ORDER", managerA)).status).toBe(200);

    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
    });
    expect(await tasksByBizNo(storeAId, order.orderNo)).toHaveLength(2);

    expect((await switchTiming(storeAId, "ON_PAY", cashierA)).status).toBe(200);
    const paid = await payOrder(order.id, 30);
    expect(paid.status).toBe(200);

    const tasks = await tasksByBizNo(storeAId, order.orderNo);
    expect(tasks).toHaveLength(3);
    expect(tasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN)).toHaveLength(1);

    // 切回 ON_ORDER，后续用例按默认口径继续
    expect((await switchTiming(storeAId, "ON_ORDER", managerA)).status).toBe(200);
  });
});

describe("未收款订单行级退菜（划菜）", () => {
  it("计件行部分退：累计已退数量/金额、应收同步减少；收款后小票按有效量额打印；已收款不可再划", async () => {
    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [
        { storeGoodsId: fixedSgA, quantity: 3 },
        { storeGoodsId: weightedSgA, weight: 1.5 },
      ],
    });
    expect(order.totalAmount).toBe(180);
    const fixedItem = order.items.find((i: { goodsName: string }) => i.goodsName === "宫保鸡丁");

    const first = await voidItem(order.id, fixedItem.id, { quantity: 1, reason: "客退一份" });
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe("CREATED");
    expect(first.body.data.totalAmount).toBe(150);
    const afterFirst = first.body.data.items.find((i: { id: string }) => i.id === fixedItem.id);
    // 快照原值不改写，另记已退数量/金额
    expect(afterFirst).toMatchObject({
      quantity: 3,
      lineAmount: 90,
      voidedQuantity: 1,
      voidedAmount: 30,
    });

    const second = await voidItem(order.id, fixedItem.id, { quantity: 1, reason: "又退一份" });
    expect(second.status).toBe(200);
    expect(second.body.data.totalAmount).toBe(120);
    expect(second.body.data.items.find((i: { id: string }) => i.id === fixedItem.id)).toMatchObject(
      {
        voidedQuantity: 2,
        voidedAmount: 60,
      },
    );

    // 收款按折后应收 120；结账单只打有效数量 1 份、金额 30
    const paid = await payOrder(order.id, 120);
    expect(paid.status).toBe(200);
    const tasks = await tasksByBizNo(storeAId, order.orderNo);
    const receipt = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT)!;
    expect(receipt.payload).toMatchObject({ totalAmount: 120, paidAmount: 120 });
    const receiptItems = receipt.payload.items as Array<Record<string, any>>;
    expect(receiptItems[0]).toMatchObject({ name: "宫保鸡丁", qty: 1, amount: 30 });

    // 已收款订单不可再划菜：改走售后退菜
    const afterPaid = await voidItem(order.id, fixedItem.id, { quantity: 1, reason: "已收款再划" });
    expect(afterPaid.status).toBe(409);
    expect(afterPaid.body.message).toContain("不可划菜");

    // 操作日志 ORDER_ITEM_VOID 留痕（每次划菜一条）
    const logs = await pool.query(
      "select action, target_type, reason from operation_logs where target_id = $1 order by created_at",
      [fixedItem.id],
    );
    expect(logs.rows).toHaveLength(2);
    expect(logs.rows[0]).toMatchObject({
      action: "ORDER_ITEM_VOID",
      target_type: "ORDER_ITEM",
      reason: "客退一份",
    });
  });

  it("称重行仅支持整行退；超量 409；全部退完自动取消订单并留痕", async () => {
    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [
        { storeGoodsId: weightedSgA, weight: 1.5 },
        { storeGoodsId: fixedSgA, quantity: 2 },
      ],
    });
    expect(order.totalAmount).toBe(150);
    const weighted = order.items.find((i: { goodsName: string }) => i.goodsName === "酱牛肉");
    const fixed = order.items.find((i: { goodsName: string }) => i.goodsName === "宫保鸡丁");

    const partialWeighted = await voidItem(order.id, weighted.id, {
      quantity: 2,
      reason: "称重拆退",
    });
    expect(partialWeighted.status).toBe(400);
    expect(partialWeighted.body.message).toContain("仅支持整行退菜");

    const voidWeighted = await voidItem(order.id, weighted.id, { reason: "客人不要牛肉了" });
    expect(voidWeighted.status).toBe(200);
    expect(voidWeighted.body.data.totalAmount).toBe(60);
    expect(
      voidWeighted.body.data.items.find((i: { id: string }) => i.id === weighted.id),
    ).toMatchObject({
      quantity: 1,
      voidedQuantity: 1,
      voidedAmount: 90,
    });

    const again = await voidItem(order.id, weighted.id, { reason: "重复退" });
    expect(again.status).toBe(409);
    expect(again.body.message).toContain("无可退数量");

    const voidFixedOne = await voidItem(order.id, fixed.id, { quantity: 1, reason: "退一份" });
    expect(voidFixedOne.status).toBe(200);
    expect(voidFixedOne.body.data.totalAmount).toBe(30);

    const overQty = await voidItem(order.id, fixed.id, { quantity: 2, reason: "超量退" });
    expect(overQty.status).toBe(409);
    expect(overQty.body.message).toContain("剩余可退 1 份");

    const voidFixedRest = await voidItem(order.id, fixed.id, { quantity: 1, reason: "全退" });
    expect(voidFixedRest.status).toBe(200);
    expect(voidFixedRest.body.data.totalAmount).toBe(0);
    expect(voidFixedRest.body.data.status).toBe("CANCELLED");
    expect(voidFixedRest.body.data.cancelReason).toBe("全部退菜：全退");

    const cancelLogs = await pool.query(
      "select action, reason from operation_logs where target_id = $1 and action = 'ORDER_CANCEL'",
      [order.id],
    );
    expect(cancelLogs.rows).toHaveLength(1);
    expect(cancelLogs.rows[0].reason).toBe("全部退菜：全退");

    // 已取消单不可收款
    const payCancelled = await payOrder(order.id, 30);
    expect(payCancelled.status).toBe(409);
  });

  it("划菜守卫：原因必填、财务无收银权限 403、跨店店长 403、不存在订单行 404", async () => {
    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
    });
    const itemId = order.items[0].id as string;

    const noReason = await voidItem(order.id, itemId, { reason: "x" });
    expect(noReason.status).toBe(400);

    // 退菜必须经理 PIN 双人复核：不带复核人 / 错误 PIN 均 403
    const noApprover = await voidItem(
      order.id,
      itemId,
      { reason: "无复核退菜", skipApprover: true },
      staffA,
    );
    expect(noApprover.status).toBe(403);
    expect(noApprover.body.message).toContain("复核 PIN");
    const badPin = await voidItem(
      order.id,
      itemId,
      { reason: "错误复核PIN", approver: { employeeNo: reviewerEmployeeNo, pin: "9999" } },
      staffA,
    );
    expect(badPin.status).toBe(403);

    expect((await voidItem(order.id, itemId, { reason: "财务越权" }, financeToken)).status).toBe(
      403,
    );
    expect((await voidItem(order.id, itemId, { reason: "跨店店长" }, managerB)).status).toBe(403);

    const missingItem = await voidItem(order.id, "00000000-0000-4000-8000-000000000000", {
      reason: "行不存在",
    });
    expect(missingItem.status).toBe(404);

    // 经理（收银线）与员工（前厅）都可划菜（均带复核 PIN）
    const byCashier = await voidItem(order.id, itemId, { reason: "经理划菜" }, cashierA);
    expect(byCashier.status).toBe(200);
    expect(byCashier.body.data.status).toBe("CANCELLED");

    const bOrder = await createOrder(
      { dineType: "DINE_IN", tableNo: "B01", items: [{ storeGoodsId: fixedSgB, quantity: 1 }] },
      managerB,
      storeBId,
    );
    const crossStore = await voidItem(
      bOrder.id,
      bOrder.items[0].id,
      { reason: "A 店长越店划 B 店单" },
      managerA,
    );
    expect(crossStore.status).toBe(403);
  });

  it("防先吃后退：已上菜行禁止未收款退菜与整单取消；已出厨单的整单取消须经理复核", async () => {
    const tableRes = await request(app)
      .post(`/api/v1/store/stores/${storeAId}/tables`)
      .set(auth(superToken))
      .send({ name: "A99", zone: "大厅", capacity: 4 });
    expect(tableRes.status).toBe(201);
    const opened = await request(app)
      .post("/api/v1/table-sessions")
      .set(auth(staffA))
      .send({ tableId: tableRes.body.data.id, partySize: 2 });
    expect(opened.status).toBe(201);
    const sessionId = opened.body.data.id as string;
    const order = await createOrder({
      dineType: "DINE_IN",
      tableSessionId: sessionId,
      items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
    });
    const itemId = order.items[0].id as string;

    // 未支付前标记已上菜 → 未收款退菜被拒
    const served = await request(app)
      .patch(`/api/v1/table-sessions/${sessionId}/served-items`)
      .set(auth(staffA))
      .send({ itemIds: [itemId], served: true });
    expect(served.status).toBe(200);

    const servedVoid = await voidItem(order.id, itemId, { reason: "吃完再退" }, staffA);
    expect(servedVoid.status).toBe(409);
    expect(servedVoid.body.message).toContain("已上菜");

    const servedCancel = await request(app)
      .patch(`/api/v1/orders/${order.id}/status`)
      .set(auth(staffA))
      .send({
        status: "CANCELLED",
        reason: "吃完整单取消",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      });
    expect(servedCancel.status).toBe(409);
    expect(servedCancel.body.message).toContain("已有上菜");

    // 未上菜但已出厨单的整单取消：缺原因 400 / 缺复核 PIN 403 / 带复核 200 且留痕
    const order2 = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
    });
    const cancelNoReason = await request(app)
      .patch(`/api/v1/orders/${order2.id}/status`)
      .set(auth(staffA))
      .send({ status: "CANCELLED", skipApprover: true });
    expect(cancelNoReason.status).toBe(400);

    const cancelNoApprover = await request(app)
      .patch(`/api/v1/orders/${order2.id}/status`)
      .set(auth(staffA))
      .send({ status: "CANCELLED", reason: "顾客临时不要" });
    expect(cancelNoApprover.status).toBe(403);
    expect(cancelNoApprover.body.message).toContain("复核 PIN");

    const cancelOk = await request(app)
      .patch(`/api/v1/orders/${order2.id}/status`)
      .set(auth(staffA))
      .send({
        status: "CANCELLED",
        reason: "顾客临时不要",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      });
    expect(cancelOk.status).toBe(200);
    const log = await pool.query(
      "select approver_name from operation_logs where target_id = $1 and action = 'ORDER_CANCEL'",
      [order2.id],
    );
    expect(log.rows[0]?.approver_name).toBe("退菜复核店长");
  });
});

describe("已收款订单售后退菜（收银线通道）", () => {
  it("店长可对已收款订单分次退菜（按行快照折退），累计不超实收；员工 403", async () => {
    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [{ storeGoodsId: fixedSgA, quantity: 3 }],
    });
    const itemId = order.items[0].id as string;
    expect((await payOrder(order.id, 90)).status).toBe(200);

    // 员工无收银线/售后权限
    const staffTry = await adjust(
      {
        orderId: order.id,
        type: "RETURN_ITEM",
        items: [{ orderItemId: itemId, quantity: 1 }],
        reason: "员工越权",
      },
      staffA,
    );
    expect(staffTry.status).toBe(403);

    // 售后退菜必须经理 PIN 双人复核
    const noApprover = await adjust(
      {
        orderId: order.id,
        type: "RETURN_ITEM",
        items: [{ orderItemId: itemId, quantity: 1 }],
        reason: "无复核退菜",
      },
      cashierA,
    );
    expect(noApprover.status).toBe(403);
    expect(noApprover.body.message).toContain("复核 PIN");

    for (const reason of ["退一份", "再退一份", "退最后一份"]) {
      const res = await adjust(
        {
          orderId: order.id,
          type: "RETURN_ITEM",
          items: [{ orderItemId: itemId, quantity: 1 }],
          reason,
          approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
        },
        cashierA,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data.amount).toBe(30);
      expect(res.body.data.approverName).toBe("退菜复核店长");
    }
    const over = await adjust(
      {
        orderId: order.id,
        type: "RETURN_ITEM",
        items: [{ orderItemId: itemId, quantity: 1 }],
        reason: "超退",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      },
      managerA,
    );
    expect(over.status).toBe(409);
    expect(over.body.message).toContain("可退数量不足");

    // 订单详情带出 3 条售后记录，订单原金额（实收）不变，净额由报表扣减
    const detail = await request(app).get(`/api/v1/orders/${order.id}`).set(auth(managerA));
    expect(detail.status).toBe(200);
    expect(detail.body.data.totalAmount).toBe(90);
    expect(detail.body.data.adjustments).toHaveLength(3);
    const totalAdjusted = detail.body.data.adjustments.reduce(
      (s: number, a: { amount: number }) => s + a.amount,
      0,
    );
    expect(totalAdjusted).toBe(90);
  });

  it("先划菜后收款再退菜：按划菜后有效数量可退、退剩余取整无尾差；含退款累计不超过实收", async () => {
    const order = await createOrder({
      dineType: "DINE_IN",
      tableNo: "A01",
      items: [
        { storeGoodsId: fixedSgA, quantity: 3 },
        { storeGoodsId: weightedSgA, weight: 1.5 },
      ],
    });
    const fixed = order.items.find((i: { goodsName: string }) => i.goodsName === "宫保鸡丁");
    const weighted = order.items.find((i: { goodsName: string }) => i.goodsName === "酱牛肉");

    expect(
      (await voidItem(order.id, fixed.id, { quantity: 1, reason: "上菜前划一份" })).status,
    ).toBe(200); // 应收 150
    expect((await payOrder(order.id, 150)).status).toBe(200);

    // 已划掉的 1 份不可再退：剩余有效 2 份
    const overReturn = await adjust(
      {
        orderId: order.id,
        type: "RETURN_ITEM",
        items: [{ orderItemId: fixed.id, quantity: 3 }],
        reason: "按原量退",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      },
      managerA,
    );
    expect(overReturn.status).toBe(409);
    expect(overReturn.body.message).toContain("剩余可退 2 份");

    const returnFixed = await adjust(
      {
        orderId: order.id,
        type: "RETURN_ITEM",
        items: [{ orderItemId: fixed.id, quantity: 2 }],
        reason: "退剩余两份",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      },
      managerA,
    );
    expect(returnFixed.status).toBe(201);
    expect(returnFixed.body.data.amount).toBe(60); // 有效金额 60（90-30），按剩余数量整取

    const returnWeighted = await adjust(
      {
        orderId: order.id,
        type: "RETURN_ITEM",
        items: [{ orderItemId: weighted.id, quantity: 1 }],
        reason: "退牛肉",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      },
      managerA,
    );
    expect(returnWeighted.status).toBe(201);
    expect(returnWeighted.body.data.amount).toBe(90);

    // 累计已退 150 == 实收 150：再退 1 元被累计上限拦截
    const refundOver = await adjust(
      { orderId: order.id, type: "REFUND", amount: 1, reason: "超额退款" },
      managerA,
    );
    expect(refundOver.status).toBe(409);
    expect(refundOver.body.message).toContain("累计售后金额不能超过订单实收");
  });
});

describe("结账后加菜（SETTLED → OPEN 重新开台）", () => {
  it("结账后不可直接加菜；重新开台后可加菜并须重新收款结账；清台后不可重开；留有操作日志", async () => {
    const opened = await request(app)
      .post("/api/v1/table-sessions")
      .set(auth(staffA))
      .send({ tableId: tableAId, partySize: 2 });
    expect(opened.status).toBe(201);
    const sessionId = opened.body.data.id as string;

    const firstOrder = await createOrder({
      dineType: "DINE_IN",
      tableSessionId: sessionId,
      items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
    });
    expect((await payOrder(firstOrder.id, 30)).status).toBe(200);
    const settled = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerA));
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe("SETTLED");
    expect(settled.body.data.settledAt).toBeTruthy();

    // 未重开前加菜被会话守卫拦截
    const blocked = await request(app)
      .post("/api/v1/orders")
      .set(auth(staffA))
      .send({
        storeId: storeAId,
        dineType: "DINE_IN",
        tableSessionId: sessionId,
        items: [{ storeGoodsId: fixedSgA, quantity: 1 }],
      });
    expect(blocked.status).toBe(409);

    // 权限：财务无前厅权限 403；跨店店长 403
    expect(
      (
        await request(app)
          .post(`/api/v1/table-sessions/${sessionId}/reopen`)
          .set(auth(financeToken))
      ).status,
    ).toBe(403);
    expect(
      (await request(app).post(`/api/v1/table-sessions/${sessionId}/reopen`).set(auth(managerB)))
        .status,
    ).toBe(403);

    // 服务员（前厅）重新开台：SETTLED → OPEN，settledAt 清空
    const reopened = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/reopen`)
      .set(auth(staffA));
    expect(reopened.status).toBe(200);
    expect(reopened.body.data.status).toBe("OPEN");
    expect(reopened.body.data.settledAt).toBeNull();

    // 幂等：OPEN 会话再点重新开台直接返回 OPEN
    const reopenedAgain = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/reopen`)
      .set(auth(managerA));
    expect(reopenedAgain.status).toBe(200);
    expect(reopenedAgain.body.data.status).toBe("OPEN");

    // 加菜落单挂在同一会话上
    const addOn = await createOrder({
      dineType: "DINE_IN",
      tableSessionId: sessionId,
      items: [{ storeGoodsId: fixedSgA, quantity: 2 }],
    });
    expect(addOn.tableNo).toBe("A01");

    // 有未收款加菜单时不能直接结账；收款后可再次结账
    const settleTooEarly = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerA));
    expect(settleTooEarly.status).toBe(400);
    expect((await payOrder(addOn.id, 60)).status).toBe(200);
    const settledAgain = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerA));
    expect(settledAgain.status).toBe(200);
    const detail = await request(app)
      .get(`/api/v1/table-sessions/${sessionId}`)
      .set(auth(managerA));
    expect(detail.body.data.orderCount).toBe(2);
    expect(detail.body.data.totalAmount).toBe(90);
    expect(detail.body.data.unpaidCount).toBe(0);

    // 清台后不可重开（桌台已释放，新客请重新开台）
    const closed = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/close`)
      .set(auth(managerA));
    expect(closed.status).toBe(200);
    const reopenClosed = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/reopen`)
      .set(auth(staffA));
    expect(reopenClosed.status).toBe(409);
    expect(reopenClosed.body.message).toContain("不可重新开台");

    // 操作日志 TABLE_REOPEN 留痕
    const logs = await pool.query(
      "select action, target_type, operator_name from operation_logs where target_id = $1 and action = 'TABLE_REOPEN'",
      [sessionId],
    );
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0]).toMatchObject({
      action: "TABLE_REOPEN",
      target_type: "TABLE_SESSION",
      operator_name: "运营员工",
    });
  });
});
