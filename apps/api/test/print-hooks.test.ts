/**
 * 集成测试：业务事件 → 打印任务钩子（下单出后厨单 / 收款出结账单）。
 * 覆盖：模板与设备路由（KITCHEN→后厨机 kitchen-default、RECEIPT→前台机 receipt-default）、
 *       载荷字段（桌台/行项目/规格/称重/金额/找零/开钱箱）、
 *       无设备或设备停用时不建单且业务照常成功、现金才开钱箱。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CASH_SHIFT_CHANNEL_LABELS,
  PAYMENT_METHOD_LABELS,
  PRINT_BIZ_TYPE,
  PRINT_PRINTER_KIND,
  PRINT_TASK_STATUS,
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

interface LoggedIn { token: string; employeeNo: string }
async function login(employeeNo: string, password: string): Promise<LoggedIn> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, employeeNo };
}
function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name: `${name}组织`, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

/** 建一个已改密、属于指定门店的活跃员工，返回其令牌（交班写需要 POS_ACCESS.cashier） */
async function activeEmployee(name: string, roles: string[], storeId: string | null): Promise<string> {
  const phone = `136${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, ...(storeId ? { storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first.token)).send({
    oldPassword: "Init@123456", newPassword: "Cashier@123456",
  });
  expect(changed.status).toBe(200);
  return (await login(employeeNo, "Cashier@123456")).token;
}

async function newPrinter(storeId: string, code: string, kind: string): Promise<string> {
  const res = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId, code, name: `${code}-设备`, kind, host: "192.168.1.50", port: 9100, clientId: "POS-HOOK-01",
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

/** 按业务单号取该门店的打印任务（走管理端接口，验证任务确实落库可查） */
async function tasksByBizNo(storeId: string, bizNo: string): Promise<Array<Record<string, any>>> {
  const res = await request(app).get("/api/v1/print/tasks").query({ storeId, bizNo, pageSize: 50 })
    .set(auth(superToken));
  expect(res.status).toBe(200);
  return res.body.data.list as Array<Record<string, any>>;
}

let storeAId = ""; // 前台机 + 后厨机齐全
let storeBId = ""; // 一台设备都没有
let storeCId = ""; // 设备停用
let frontPrinterAId = "";
let kitchenPrinterAId = "";
let fixedSgId = ""; // A 店计件
let weightedSgId = ""; // A 店称重
let fixedSgBId = ""; // B 店计件
let fixedSgCId = ""; // C 店计件
let cashierToken = ""; // A 店收银（交班写门槛 POS_ACCESS.cashier）

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_task_events, print_tasks, print_printers,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = (await login(seeded.employeeNo, SUPER_PASSWORD)).token;

  storeAId = await newStore("HOOK_A", "钩子测试A店");
  storeBId = await newStore("HOOK_B", "钩子测试B店");
  storeCId = await newStore("HOOK_C", "钩子测试C店");
  frontPrinterAId = await newPrinter(storeAId, "HOOK-A-FRONT", PRINT_PRINTER_KIND.FRONT);
  kitchenPrinterAId = await newPrinter(storeAId, "HOOK-A-KITCHEN", PRINT_PRINTER_KIND.KITCHEN);
  const cPrinterId = await newPrinter(storeCId, "HOOK-C-FRONT", PRINT_PRINTER_KIND.FRONT);
  const disabled = await request(app).patch(`/api/v1/print/printers/${cPrinterId}`).set(auth(superToken))
    .send({ status: "DISABLED" });
  expect(disabled.status).toBe(200);

  async function newGoods(code: string, name: string, pricingType: string, unit: string, price: number) {
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code, name, pricingType, unit, guidePrice: price, minPrice: price - 5, maxPrice: price + 5,
    });
    expect(g.status).toBe(201);
    return g.body.data.id as string;
  }
  const fixedGoodsId = await newGoods("HOOK_FIXED", "宫保鸡丁", "FIXED", "份", 28);
  const weightedGoodsId = await newGoods("HOOK_WEIGHTED", "酱牛肉", "WEIGHTED", "斤", 60);

  async function putOnSale(storeId: string, goodsId: string, price: number): Promise<string> {
    const res = await request(app).post(`/api/v1/store/stores/${storeId}/goods`).set(auth(superToken))
      .send({ goodsId, price });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }
  fixedSgId = await putOnSale(storeAId, fixedGoodsId, 30);
  weightedSgId = await putOnSale(storeAId, weightedGoodsId, 60);
  fixedSgBId = await putOnSale(storeBId, fixedGoodsId, 30);
  fixedSgCId = await putOnSale(storeCId, fixedGoodsId, 30);

  cashierToken = await activeEmployee("钩子收银", [ROLE_CODES.MANAGER], storeAId);

  // 本文件验证「先付后吃」口径：把 A 店显式切到 ON_PAY（收款后出后厨单）。
  // 默认口径（新门店/迁移默认 ON_ORDER 落单即出后厨单）的用例见 store-order-ops.test.ts。
  const switched = await request(app).patch(`/api/v1/store/stores/${storeAId}`).set(auth(superToken)).send({
    kitchenPrintTiming: "ON_PAY",
  });
  expect(switched.status).toBe(200);
  expect(switched.body.data.kitchenPrintTiming).toBe("ON_PAY");
});

describe("打印触发时机：收款才出单", () => {
  it("下单不出单；收款才同时生成后厨单与结账单（与 KDS/库存同一触发点）", async () => {
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      dineType: "DINE_IN",
      tableNo: "A08",
      remark: "少盐",
      items: [
        { storeGoodsId: fixedSgId, quantity: 2, remark: "不要辣" },
        { storeGoodsId: weightedSgId, weight: 1.5 },
      ],
    });
    expect(res.status).toBe(201);
    const order = res.body.data;
    expect(await tasksByBizNo(storeAId, order.orderNo)).toHaveLength(0);

    const paid = await request(app).post(`/api/v1/orders/${order.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 200 });
    expect(paid.status).toBe(200);

    const tasks = await tasksByBizNo(storeAId, order.orderNo);
    expect(tasks).toHaveLength(2);
    const kitchen = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN)!;
    expect(kitchen).toBeTruthy();
    expect(kitchen.printerId).toBe(kitchenPrinterAId);
    expect(kitchen.templateId).toBe(PRINT_TEMPLATE_IDS.KITCHEN);
    expect(kitchen.status).toBe(PRINT_TASK_STATUS.PENDING);
    expect(kitchen.payload).toMatchObject({
      tableNo: "A08",
      orderNo: order.orderNo,
      remark: "少盐",
    });
    const items = kitchen.payload.items as Array<Record<string, any>>;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ name: "宫保鸡丁", qty: 2, amount: 60, remark: "不要辣" });
    // 称重行：数量列打重量，单位并入 spec（后厨单不打金额，但载荷仍带 amount 供复核）
    expect(items[1]).toMatchObject({ name: "酱牛肉", qty: 1.5, amount: 90, spec: "斤" });

    expect(tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT)).toBeTruthy();
  });

  it("外带单无桌台：收款后厨单载荷 tableNo 回落为「外带」", async () => {
    const res = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      dineType: "TAKEOUT",
      items: [{ storeGoodsId: fixedSgId, quantity: 1 }],
    });
    expect(res.status).toBe(201);
    const paid = await request(app).post(`/api/v1/orders/${res.body.data.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 30 });
    expect(paid.status).toBe(200);
    const tasks = await tasksByBizNo(storeAId, res.body.data.orderNo);
    const kitchen = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN)!;
    expect(kitchen.payload).toMatchObject({ tableNo: "外带" });
  });

  it("取消单不残留未下发打印任务", async () => {
    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      items: [{ storeGoodsId: fixedSgId, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const cancelled = await request(app).patch(`/api/v1/orders/${created.body.data.id}/status`)
      .set(auth(superToken)).send({ status: "CANCELLED" });
    expect(cancelled.status).toBe(200);
    const tasks = await tasksByBizNo(storeAId, created.body.data.orderNo);
    expect(tasks).toHaveLength(0);
  });
});

describe("收款 → 结账单", () => {
  it("现金收款生成 RECEIPT 任务：路由到前台机、模板 receipt-default、含合计/实收/找零/开钱箱", async () => {
    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      tableNo: "A09",
      items: [{ storeGoodsId: fixedSgId, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const order = created.body.data;

    const paid = await request(app).post(`/api/v1/orders/${order.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 50 });
    expect(paid.status).toBe(200);

    const tasks = await tasksByBizNo(storeAId, order.orderNo);
    // 收款一次出两张：后厨单 + 结账单
    expect(tasks).toHaveLength(2);
    const receipt = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT)!;
    expect(receipt).toBeTruthy();
    expect(receipt.printerId).toBe(frontPrinterAId);
    expect(receipt.templateId).toBe(PRINT_TEMPLATE_IDS.RECEIPT);
    expect(receipt.status).toBe(PRINT_TASK_STATUS.PENDING);
    expect(receipt.payload).toMatchObject({
      storeName: "钩子测试A店组织",
      orderNo: order.orderNo,
      tableNo: "A09",
      operatorName: "超级管理员",
      totalAmount: 30,
      paidAmount: 50,
      changeAmount: 20,
      payMethodLabel: PAYMENT_METHOD_LABELS.CASH,
      openDrawer: true,
    });
    expect((receipt.payload.items as Array<Record<string, any>>)[0]).toMatchObject({
      name: "宫保鸡丁", qty: 1, amount: 30,
    });
    expect(receipt.payload.paidAt as string).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("非现金收款不开钱箱", async () => {
    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeAId,
      items: [{ storeGoodsId: fixedSgId, quantity: 1 }],
    });
    const paid = await request(app).post(`/api/v1/orders/${created.body.data.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "WECHAT", receivedAmount: 30 });
    expect(paid.status).toBe(200);
    const tasks = await tasksByBizNo(storeAId, created.body.data.orderNo);
    const receipt = tasks.find((t) => t.bizType === PRINT_BIZ_TYPE.RECEIPT)!;
    expect(receipt.payload).toMatchObject({
      payMethodLabel: PAYMENT_METHOD_LABELS.WECHAT, paidAmount: 30, changeAmount: 0, openDrawer: false,
    });
  });
});

describe("无设备 / 设备停用：不阻断业务", () => {
  it("门店未配置任何打印设备：下单与收款照常成功，且不建任务", async () => {
    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeBId,
      items: [{ storeGoodsId: fixedSgBId, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const paid = await request(app).post(`/api/v1/orders/${created.body.data.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 30 });
    expect(paid.status).toBe(200);

    const tasks = await tasksByBizNo(storeBId, created.body.data.orderNo);
    expect(tasks).toHaveLength(0);
  });

  it("设备已停用：收款不自动建单（不把任务塞给停用设备）", async () => {
    const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
      storeId: storeCId,
      items: [{ storeGoodsId: fixedSgCId, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const paid = await request(app).post(`/api/v1/orders/${created.body.data.id}/pay`).set(auth(superToken))
      .send({ paymentMethod: "CASH", receivedAmount: 30 });
    expect(paid.status).toBe(200);
    const tasks = await tasksByBizNo(storeCId, created.body.data.orderNo);
    expect(tasks).toHaveLength(0);
  });
});

describe("交班 → 交班单", () => {
  it("交班成功生成 SHIFT 任务：打前台机、模板 shift-default、渠道汇总与长短款齐全", async () => {
    const endedAt = new Date().toISOString();
    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    const res = await request(app).post("/api/v1/cash-shifts").set(auth(cashierToken)).send({
      storeId: storeAId,
      startedAt,
      endedAt,
      cashFloat: 500,
      cashCounted: 530,
      remark: "交给晚班",
    });
    expect(res.status).toBe(201);
    const report = res.body.data;
    // 长短款服务端口径：实收 - 备用金 - 应收现金
    expect(report.cashDiff).toBeCloseTo(530 - 500 - report.cashExpected, 2);

    // 交班单业务单号 CS-YYYY-MM-DD-<交班记录短码>（走库取号，避免测试跨零点算日期）
    const bizRow = await pool.query<{ biz_no: string }>(
      "SELECT biz_no FROM print_tasks WHERE store_id = $1 AND biz_type = 'SHIFT' ORDER BY created_at DESC LIMIT 1",
      [storeAId],
    );
    const bizNo = bizRow.rows[0]!.biz_no;
    expect(bizNo).toMatch(/^CS-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/);
    expect(bizNo.endsWith((report.id as string).slice(0, 8))).toBe(true);

    const tasks = await tasksByBizNo(storeAId, bizNo);
    expect(tasks).toHaveLength(1);
    const task = tasks[0]!;
    expect(task.bizType).toBe(PRINT_BIZ_TYPE.SHIFT);
    expect(task.printerId).toBe(frontPrinterAId);
    expect(task.templateId).toBe(PRINT_TEMPLATE_IDS.SHIFT);
    expect(task.status).toBe(PRINT_TASK_STATUS.PENDING);
    expect(task.payload).toMatchObject({
      storeName: "钩子测试A店组织",
      cashierName: "钩子收银",
      cashFloat: 500,
      cashCounted: 530,
      cashDiff: report.cashDiff,
      remark: "交给晚班",
    });
    expect(task.payload.startedAt as string).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    const channels = task.payload.channels as Array<Record<string, any>>;
    const cashRow = channels.find((c) => c.name === CASH_SHIFT_CHANNEL_LABELS.CASH);
    expect(cashRow).toBeTruthy();
    expect(cashRow!.amount).toBe(report.cashExpected);
    // 票面只列有单渠道，零值渠道不刷空行
    expect(channels.every((c) => (c.count as number) > 0)).toBe(true);
  });

  it("无设备门店交班：交班照常成功且不建任务", async () => {
    const endedAt = new Date().toISOString();
    const startedAt = new Date(Date.now() - 600_000).toISOString();
    const managerB = await activeEmployee("钩子B店收银", [ROLE_CODES.MANAGER], storeBId);
    const res = await request(app).post("/api/v1/cash-shifts").set(auth(managerB)).send({
      storeId: storeBId, startedAt, endedAt, cashFloat: 100, cashCounted: 100,
    });
    expect(res.status).toBe(201);
    const rows = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM print_tasks WHERE store_id = $1", [storeBId],
    );
    expect(rows.rows[0]!.count).toBe("0");
  });
});
