/**
 * 集成测试：分厨打印路由 + 独立单据（加菜单 / 退菜单 / 预结单）。
 * 覆盖：路由规则 CRUD 与校验 / 入队按「单品 > 分类（含祖先继承）> 默认后厨机」拆单 /
 *       规则设备停用回退 / 加菜判定与开关回退 / 退菜单与开关 / 预结单与开关、权限与状态。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  PRINT_BIZ_TYPE,
  PRINT_PRINTER_KIND,
  PRINT_TEMPLATE_IDS,
  PRINT_CONTENT_DEFAULTS,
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
      clientId: "POS-ROUTE-01",
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function newCategory(name: string, code: string, parentId?: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/store/categories")
    .set(auth(superToken))
    .send({ name, code, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function newGoods(
  code: string,
  name: string,
  categoryId: string | null,
  price = 20,
): Promise<string> {
  const res = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code,
      name,
      ...(categoryId ? { categoryId } : {}),
      pricingType: "FIXED",
      unit: "份",
      guidePrice: price,
      minPrice: price - 5,
      maxPrice: price + 5,
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function putOnSale(storeId: string, goodsId: string, price: number): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId, price });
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
async function saveSettings(storeId: string, patch: Record<string, unknown>): Promise<void> {
  const res = await request(app)
    .put("/api/v1/print/settings")
    .set(auth(superToken))
    .send({ storeId, ...PRINT_CONTENT_DEFAULTS, ...patch });
  expect(res.status).toBe(200);
}

let storeId = "";
let otherStoreId = "";
let frontId = "";
let kDefaultId = ""; // 最早启用：默认后厨机
let kHotId = "";
let kColdId = "";
let hotCategoryId = "";
let hotSubCategoryId = "";
let coldCategoryId = "";
let drinkCategoryId = "";
let gHotId = "";
let gColdId = "";
let gDrinkId = "";
let gPlainId = "";
let sgHot = "";
let sgCold = "";
let sgDrink = "";
let sgPlain = "";
let cashierToken = "";
let managerToken = "";
let reviewerEmployeeNo = "";

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_routing_rules, print_task_events, print_tasks, print_printers, print_settings,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeId = await newStore("ROUTE_A", "分厨测试A店");
  otherStoreId = await newStore("ROUTE_B", "分厨测试B店");
  frontId = await newPrinter(storeId, "ROUTE-A-FRONT", PRINT_PRINTER_KIND.FRONT);
  kDefaultId = await newPrinter(storeId, "ROUTE-A-K0", PRINT_PRINTER_KIND.KITCHEN);
  kHotId = await newPrinter(storeId, "ROUTE-A-HOT", PRINT_PRINTER_KIND.KITCHEN);
  kColdId = await newPrinter(storeId, "ROUTE-A-COLD", PRINT_PRINTER_KIND.KITCHEN);

  hotCategoryId = await newCategory("热菜", "ROUTE_HOT");
  hotSubCategoryId = await newCategory("热炒", "ROUTE_HOT_SUB", hotCategoryId);
  coldCategoryId = await newCategory("凉菜", "ROUTE_COLD");
  drinkCategoryId = await newCategory("水吧", "ROUTE_DRINK");

  gHotId = await newGoods("ROUTE_GHOT", "宫保鸡丁", hotSubCategoryId);
  gColdId = await newGoods("ROUTE_GCOLD", "拍黄瓜", coldCategoryId);
  gDrinkId = await newGoods("ROUTE_GDRINK", "酸梅汤", drinkCategoryId);
  gPlainId = await newGoods("ROUTE_GPLAIN", "米饭", null, 5);

  sgHot = await putOnSale(storeId, gHotId, 20);
  sgCold = await putOnSale(storeId, gColdId, 20);
  sgDrink = await putOnSale(storeId, gDrinkId, 20);
  sgPlain = await putOnSale(storeId, gPlainId, 5);

  cashierToken = await activeEmployee("分厨收银", [ROLE_CODES.MANAGER], storeId, "Cashier@123456");
  managerToken = await activeEmployee(
    "分厨店长",
    [ROLE_CODES.STORE_MANAGER],
    storeId,
    "Manager@123456",
  );
  const reviewer = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name: "分厨复核店长",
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

describe("分厨路由规则管理", () => {
  it("保存分类 + 单品规则，查询带打印机与分类/单品名", async () => {
    const res = await request(app)
      .put("/api/v1/print/routing")
      .set(auth(superToken))
      .send({
        storeId,
        rules: [
          { scope: "CATEGORY", categoryId: hotCategoryId, printerId: kHotId },
          { scope: "CATEGORY", categoryId: coldCategoryId, printerId: kColdId },
          { scope: "GOODS", goodsId: gColdId, printerId: kHotId },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(3);
    const goodsRule = res.body.data.find((r: any) => r.scope === "GOODS");
    expect(goodsRule).toMatchObject({
      goodsId: gColdId,
      goodsName: "拍黄瓜",
      printerId: kHotId,
      printerCode: "ROUTE-A-HOT",
    });
    const catRule = res.body.data.find((r: any) => r.categoryId === hotCategoryId);
    expect(catRule).toMatchObject({ categoryName: "热菜", printerName: "ROUTE-A-HOT-设备" });

    const read = await request(app)
      .get("/api/v1/print/routing")
      .query({ storeId })
      .set(auth(managerToken));
    expect(read.status).toBe(200);
    expect(read.body.data).toHaveLength(3);
  });

  it("校验：只能绑后厨机、不可重复、分类须存在、跨店拒绝", async () => {
    const front = await request(app)
      .put("/api/v1/print/routing")
      .set(auth(superToken))
      .send({
        storeId,
        rules: [{ scope: "CATEGORY", categoryId: hotCategoryId, printerId: frontId }],
      });
    expect(front.status).toBe(400);
    const dup = await request(app)
      .put("/api/v1/print/routing")
      .set(auth(superToken))
      .send({
        storeId,
        rules: [
          { scope: "CATEGORY", categoryId: hotCategoryId, printerId: kHotId },
          { scope: "CATEGORY", categoryId: hotCategoryId, printerId: kColdId },
        ],
      });
    expect(dup.status).toBe(400);
    const missing = await request(app)
      .put("/api/v1/print/routing")
      .set(auth(superToken))
      .send({
        storeId,
        rules: [
          {
            scope: "CATEGORY",
            categoryId: "00000000-0000-4000-8000-000000000000",
            printerId: kHotId,
          },
        ],
      });
    expect(missing.status).toBe(400);
    const crossStore = await request(app)
      .get("/api/v1/print/routing")
      .query({ storeId: otherStoreId })
      .set(auth(managerToken));
    expect(crossStore.status).toBe(403);
  });
});

describe("入队拆分：单品 > 分类（祖先继承）> 默认后厨机", () => {
  it("一单跨多个档口 → 拆成多张后厨任务，菜品不重不漏", async () => {
    const res = await request(app)
      .post("/api/v1/orders")
      .set(auth(superToken))
      .send({
        storeId,
        dineType: "DINE_IN",
        tableNo: "R01",
        items: [
          { storeGoodsId: sgHot, quantity: 1 },
          { storeGoodsId: sgCold, quantity: 2 },
          { storeGoodsId: sgDrink, quantity: 3 },
          { storeGoodsId: sgPlain, quantity: 1 },
        ],
      });
    expect(res.status).toBe(201);
    const tasks = await tasksByBizNo(storeId, res.body.data.orderNo);
    const kitchenTasks = tasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN);
    expect(kitchenTasks).toHaveLength(2);
    // 热菜分类（子分类继承）：宫保鸡丁 → HOT 机
    // 凉菜单品覆盖：拍黄瓜 → HOT 机（覆盖分类规则）
    // 水吧无规则、米饭无分类 → 默认后厨机（最早启用）
    const hotTask = kitchenTasks.find((t) => t.printerId === kHotId)!;
    const defaultTask = kitchenTasks.find((t) => t.printerId === kDefaultId)!;
    expect(hotTask).toBeTruthy();
    expect(defaultTask).toBeTruthy();
    expect(kitchenTasks.some((t) => t.printerId === kColdId)).toBe(false);
    expect(hotTask.templateId).toBe(PRINT_TEMPLATE_IDS.KITCHEN);
    const hotNames = (hotTask.payload.items as any[]).map((i) => i.name).sort();
    expect(hotNames).toEqual(["宫保鸡丁", "拍黄瓜"]);
    const defaultNames = (defaultTask.payload.items as any[]).map((i) => i.name).sort();
    expect(defaultNames).toEqual(["米饭", "酸梅汤"]);
    // 每张任务都带 printSettings 快照
    expect(hotTask.payload.printSettings).toMatchObject({
      kitchenFooter: PRINT_CONTENT_DEFAULTS.kitchenFooter,
    });
  });

  it("规则指向的设备停用 → 该档口回退默认后厨机，不漏单", async () => {
    const disabled = await request(app)
      .patch(`/api/v1/print/printers/${kHotId}`)
      .set(auth(superToken))
      .send({ status: "DISABLED" });
    expect(disabled.status).toBe(200);
    const res = await request(app)
      .post("/api/v1/orders")
      .set(auth(superToken))
      .send({
        storeId,
        dineType: "TAKEOUT",
        items: [{ storeGoodsId: sgHot, quantity: 1 }],
      });
    expect(res.status).toBe(201);
    const kitchen = (await tasksByBizNo(storeId, res.body.data.orderNo)).filter(
      (t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN,
    );
    expect(kitchen).toHaveLength(1);
    expect(kitchen[0]!.printerId).toBe(kDefaultId);
    await request(app)
      .patch(`/api/v1/print/printers/${kHotId}`)
      .set(auth(superToken))
      .send({ status: "ENABLED" });
  });
});

describe("独立单据：加菜单 / 退菜单 / 预结单", () => {
  let tableId = "";
  let sessionId = "";
  let firstOrder: any;
  let secondOrder: any;

  it("同桌台会话第二张订单出加菜单（模板 add-default），首单仍是后厨单", async () => {
    const table = await request(app)
      .post(`/api/v1/store/stores/${storeId}/tables`)
      .set(auth(superToken))
      .send({ name: "R08", capacity: 4 });
    expect(table.status).toBe(201);
    tableId = table.body.data.id;
    const session = await request(app)
      .post("/api/v1/table-sessions")
      .set(auth(cashierToken))
      .send({ tableId, partySize: 2 });
    expect(session.status).toBe(201);
    sessionId = session.body.data.id;

    const first = await request(app)
      .post("/api/v1/orders")
      .set(auth(cashierToken))
      .send({
        storeId,
        dineType: "DINE_IN",
        tableSessionId: sessionId,
        items: [{ storeGoodsId: sgHot, quantity: 1 }],
      });
    expect(first.status).toBe(201);
    firstOrder = first.body.data;
    const firstTasks = await tasksByBizNo(storeId, firstOrder.orderNo);
    const firstKitchen = firstTasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.KITCHEN);
    expect(firstKitchen).toHaveLength(1);
    expect(firstKitchen[0]).toMatchObject({
      templateId: PRINT_TEMPLATE_IDS.KITCHEN,
      printerId: kHotId,
    });
    // 堂食落单同时出压桌单：前台机 + table-default，不显示金额
    const firstTable = firstTasks.find((t) => t.bizType === PRINT_BIZ_TYPE.TABLE)!;
    expect(firstTable).toBeTruthy();
    expect(firstTable).toMatchObject({
      templateId: PRINT_TEMPLATE_IDS.TABLE,
      printerId: frontId,
    });
    expect(firstTable.payload).toMatchObject({ isTableTicket: true, tableNo: "R08" });

    const second = await request(app)
      .post("/api/v1/orders")
      .set(auth(cashierToken))
      .send({
        storeId,
        dineType: "DINE_IN",
        tableSessionId: sessionId,
        items: [{ storeGoodsId: sgHot, quantity: 2 }],
      });
    expect(second.status).toBe(201);
    secondOrder = second.body.data;
    const secondTasks = await tasksByBizNo(storeId, secondOrder.orderNo);
    const secondAdd = secondTasks.filter((t) => t.bizType === PRINT_BIZ_TYPE.ADD);
    expect(secondAdd).toHaveLength(1);
    expect(secondAdd[0]).toMatchObject({
      templateId: PRINT_TEMPLATE_IDS.ADD,
      printerId: kHotId,
    });
    expect(secondAdd[0]!.payload).toMatchObject({ isAdd: true, orderNo: secondOrder.orderNo });
    expect(secondTasks.some((t) => t.bizType === PRINT_BIZ_TYPE.TABLE)).toBe(true);
  });

  it("退菜生成退菜单（模板 void-default，数量/原因/操作人），路由到对应档口", async () => {
    const voided = await request(app)
      .post(`/api/v1/orders/${secondOrder.id}/items/${secondOrder.items[0].id}/void`)
      .set(auth(cashierToken))
      .send({
        quantity: 1,
        reason: "顾客临时不要",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      });
    expect(voided.status).toBe(200);
    const res = await request(app)
      .get("/api/v1/print/tasks")
      .query({ storeId, bizType: PRINT_BIZ_TYPE.VOID, pageSize: 50 })
      .set(auth(superToken));
    expect(res.status).toBe(200);
    const task = (res.body.data.list as any[]).find((t) =>
      String(t.bizNo).startsWith(`${secondOrder.orderNo}-V`),
    );
    expect(task).toBeTruthy();
    expect(task).toMatchObject({
      templateId: PRINT_TEMPLATE_IDS.VOID,
      printerId: kHotId,
    });
    expect(task.payload).toMatchObject({
      orderNo: secondOrder.orderNo,
      tableNo: "R08",
      reason: "顾客临时不要",
      operatorName: "分厨收银",
      voidAmount: 20,
      allVoided: false,
    });
    expect(task.payload.items[0]).toMatchObject({ name: "宫保鸡丁", qty: 1 });
  });

  it("预结单：打在前台机、模板 precheck-default、不打支付字段；非待收款单拒绝", async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${secondOrder.id}/precheck-print`)
      .set(auth(cashierToken));
    expect(res.status).toBe(200);
    expect(res.body.data.taskNo).toBeTruthy();
    const precheckList = await request(app)
      .get("/api/v1/print/tasks")
      .query({ storeId, bizType: PRINT_BIZ_TYPE.PRECHECK, pageSize: 50 })
      .set(auth(superToken));
    expect(precheckList.status).toBe(200);
    const tasks = (precheckList.body.data.list as any[]).filter((t) =>
      String(t.bizNo).startsWith(`${secondOrder.orderNo}-PRE-`),
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      templateId: PRINT_TEMPLATE_IDS.PRECHECK,
      printerId: frontId,
    });
    expect(tasks[0]!.payload).toMatchObject({
      storeName: "分厨测试A店组织",
      orderNo: secondOrder.orderNo,
      tableNo: "R08",
      operatorName: "分厨收银",
      totalAmount: 20,
    });
    expect(tasks[0]!.payload.payMethodLabel).toBeUndefined();
    expect(tasks[0]!.payload.paidAmount).toBeUndefined();

    // 普通员工没有收银写权限
    const waiterToken = await activeEmployee(
      "分厨服务员",
      [ROLE_CODES.STAFF],
      storeId,
      "Waiter@123456",
    );
    const forbidden = await request(app)
      .post(`/api/v1/orders/${secondOrder.id}/precheck-print`)
      .set(auth(waiterToken));
    expect(forbidden.status).toBe(403);

    // 已收款订单不可再打预结单
    const paid = await request(app)
      .post(`/api/v1/orders/${firstOrder.id}/pay`)
      .set(auth(cashierToken))
      .send({ paymentMethod: "CASH", receivedAmount: 50 });
    expect(paid.status).toBe(200);
    const paidPrecheck = await request(app)
      .post(`/api/v1/orders/${firstOrder.id}/precheck-print`)
      .set(auth(cashierToken));
    expect(paidPrecheck.status).toBe(409);
  });

  it("开关关闭：加菜单回退普通后厨单、退菜单/预结单不建单并明确报错", async () => {
    await saveSettings(storeId, {
      addTicketEnabled: false,
      voidTicketEnabled: false,
      precheckEnabled: false,
      tableTicketEnabled: false,
    });
    const add = await request(app)
      .post("/api/v1/orders")
      .set(auth(cashierToken))
      .send({
        storeId,
        dineType: "DINE_IN",
        tableSessionId: sessionId,
        items: [{ storeGoodsId: sgHot, quantity: 1 }],
      });
    expect(add.status).toBe(201);
    const addTasks = await tasksByBizNo(storeId, add.body.data.orderNo);
    expect(addTasks).toHaveLength(1);
    expect(addTasks[0]).toMatchObject({
      bizType: PRINT_BIZ_TYPE.KITCHEN,
      templateId: PRINT_TEMPLATE_IDS.KITCHEN,
    });
    expect(addTasks.some((t) => t.bizType === PRINT_BIZ_TYPE.TABLE)).toBe(false);

    const voided = await request(app)
      .post(`/api/v1/orders/${add.body.data.id}/items/${add.body.data.items[0].id}/void`)
      .set(auth(cashierToken))
      .send({
        reason: "开关关闭测试",
        approver: { employeeNo: reviewerEmployeeNo, pin: "4321" },
      });
    expect(voided.status).toBe(200);
    const voidTasks = await request(app)
      .get("/api/v1/print/tasks")
      .query({ storeId, bizType: PRINT_BIZ_TYPE.VOID, pageSize: 50 })
      .set(auth(superToken));
    expect(
      (voidTasks.body.data.list as any[]).some((t) =>
        String(t.bizNo).startsWith(`${add.body.data.orderNo}-V`),
      ),
    ).toBe(false);

    const precheck = await request(app)
      .post(`/api/v1/orders/${secondOrder.id}/precheck-print`)
      .set(auth(cashierToken));
    expect(precheck.status).toBe(400);
    expect(JSON.stringify(precheck.body)).toContain("预结单");
  });
});
