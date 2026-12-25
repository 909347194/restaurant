/**
 * 集成测试：门店打印内容（小票模板）配置 + 入队快照 + 打印份数。
 * 覆盖：默认值 / 校验 / 权限与门店范围 / 保存读取 / 入队 payload.printSettings 快照 /
 *       结账&后厨按份数建多任务、退款不扩份 / 改配置不影响历史任务。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { PRINT_CONTENT_DEFAULTS, PRINT_BIZ_TYPE, PRINT_PRINTER_KIND } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { db, pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { enqueueBizTaskTx } from "../src/modules/print/print.service.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let kitchenAId = "";
let frontAId = "";
let kitchenBId = "";
let frontBId = "";
let managerA = "";
let managerB = "";
let financeToken = "";
let staffToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}
async function activeEmployee(
  name: string,
  roles: string[],
  storeId: string | null,
  password: string,
): Promise<string> {
  const phone = `135${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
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
  const firstToken = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(firstToken))
    .send({
      oldPassword: "Init@123456",
      newPassword: password,
    });
  expect(changed.status).toBe(200);
  return login(employeeNo, password);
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
async function newPrinter(storeId: string, code: string, kind: string): Promise<string> {
  const res = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId,
    code,
    name: code,
    kind,
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

const SAVED = {
  headerNote: "北京市朝阳区望京街 1 号\n订餐电话 010-12345678",
  receiptFooter: "谢谢光临，欢迎再来",
  kitchenFooter: "请尽快出餐，谢谢师傅",
  receiptCopies: 2,
  kitchenCopies: 3,
  addTicketEnabled: true,
  voidTicketEnabled: true,
  precheckEnabled: true,
  tableTicketEnabled: true,
};

async function enqueue(
  storeId: string,
  bizType: string,
  bizNo: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    await enqueueBizTaskTx(tx as never, {
      storeId,
      bizType,
      bizNo,
      payload: { orderNo: bizNo, ...payload },
      operatorName: "测试员",
    });
  });
}
async function tasksOf(
  bizNo: string,
): Promise<Array<{ task_no: string; printer_id: string; payload: any }>> {
  const result = await pool.query(
    "select task_no, printer_id, payload from print_tasks where biz_no = $1 order by created_at, task_no",
    [bizNo],
  );
  return result.rows;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_routing_rules, print_task_events, print_tasks, print_printers, print_settings,
       order_items, orders, stores, org_closure, org_units, refresh_tokens, employees
       RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("PSET_A", "内容配置A店");
  storeBId = await newStore("PSET_B", "内容配置B店");
  kitchenAId = await newPrinter(storeAId, "PSET-A-KITCHEN", PRINT_PRINTER_KIND.KITCHEN);
  frontAId = await newPrinter(storeAId, "PSET-A-FRONT", PRINT_PRINTER_KIND.FRONT);
  kitchenBId = await newPrinter(storeBId, "PSET-B-KITCHEN", PRINT_PRINTER_KIND.KITCHEN);
  frontBId = await newPrinter(storeBId, "PSET-B-FRONT", PRINT_PRINTER_KIND.FRONT);

  managerA = await activeEmployee("内容A店长", ["STORE_MANAGER"], storeAId, "Mgr@123456");
  managerB = await activeEmployee("内容B店长", ["STORE_MANAGER"], storeBId, "Mgr@123456");
  financeToken = await activeEmployee("内容财务", ["FINANCE"], null, "Fin@123456");
  staffToken = await activeEmployee("内容员工", ["STAFF"], storeAId, "Stf@123456");
}, 60_000);

describe("打印内容配置：读取 / 保存 / 校验 / 权限", () => {
  it("未保存过返回默认值，且不落库", async () => {
    const res = await request(app)
      .get(`/api/v1/print/settings?storeId=${storeAId}`)
      .set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ storeId: storeAId, ...PRINT_CONTENT_DEFAULTS });
    const rows = await pool.query("select * from print_settings where store_id = $1", [storeAId]);
    expect(rows.rows).toHaveLength(0);
  });

  it("份数越界 / 超长文本被拒绝", async () => {
    const base = { storeId: storeAId, ...PRINT_CONTENT_DEFAULTS };
    const zero = await request(app)
      .put("/api/v1/print/settings")
      .set(auth(superToken))
      .send({ ...base, receiptCopies: 0 });
    expect(zero.status).toBe(400);
    const four = await request(app)
      .put("/api/v1/print/settings")
      .set(auth(superToken))
      .send({ ...base, kitchenCopies: 4 });
    expect(four.status).toBe(400);
    const long = await request(app)
      .put("/api/v1/print/settings")
      .set(auth(superToken))
      .send({ ...base, receiptFooter: "长".repeat(121) });
    expect(long.status).toBe(400);
  });

  it("超管可保存本店配置并读回；店长可读写本店；越店与低权限被拒", async () => {
    const saved = await request(app)
      .put("/api/v1/print/settings")
      .set(auth(superToken))
      .send({ storeId: storeAId, ...SAVED });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toEqual({ storeId: storeAId, ...SAVED });

    const readByManager = await request(app)
      .get(`/api/v1/print/settings?storeId=${storeAId}`)
      .set(auth(managerA));
    expect(readByManager.status).toBe(200);
    expect(readByManager.body.data).toMatchObject(SAVED);

    const managerSave = await request(app)
      .put("/api/v1/print/settings")
      .set(auth(managerA))
      .send({ storeId: storeAId, ...SAVED, receiptFooter: "谢谢光临，欢迎再来" });
    expect(managerSave.status).toBe(200);

    const crossWrite = await request(app)
      .put("/api/v1/print/settings")
      .set(auth(managerB))
      .send({ storeId: storeAId, ...SAVED });
    expect(crossWrite.status).toBe(403);
    const crossRead = await request(app)
      .get(`/api/v1/print/settings?storeId=${storeAId}`)
      .set(auth(managerB));
    expect(crossRead.status).toBe(403);

    expect(
      (await request(app).get(`/api/v1/print/settings?storeId=${storeAId}`).set(auth(financeToken)))
        .status,
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/print/settings?storeId=${storeAId}`).set(auth(staffToken)))
        .status,
    ).toBe(403);
  });
});

describe("打印内容配置：入队快照与打印份数", () => {
  it("后厨单按 kitchenCopies 建多任务，任务载荷带门店配置快照", async () => {
    await enqueue(storeAId, PRINT_BIZ_TYPE.KITCHEN, "BIZ-K-1");
    const rows = await tasksOf("BIZ-K-1");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.printer_id).toBe(kitchenAId);
      expect(row.payload.printSettings).toMatchObject(SAVED);
    }
  });

  it("结账单按 receiptCopies 建多任务，路由前台机；退款单不扩份", async () => {
    await enqueue(storeAId, PRINT_BIZ_TYPE.RECEIPT, "BIZ-R-1");
    const receipts = await tasksOf("BIZ-R-1");
    expect(receipts).toHaveLength(2);
    expect(receipts.every((r) => r.printer_id === frontAId)).toBe(true);

    await enqueue(storeAId, PRINT_BIZ_TYPE.REFUND, "BIZ-RF-1");
    const refunds = await tasksOf("BIZ-RF-1");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.payload.printSettings).toMatchObject(SAVED);
  });

  it("结账单多份时只有第一份带开钱箱（openDrawer），其余份置 false", async () => {
    await enqueue(storeAId, PRINT_BIZ_TYPE.RECEIPT, "BIZ-R-DRAWER", { openDrawer: true });
    const rows = await tasksOf("BIZ-R-DRAWER");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.payload.openDrawer).toBe(true);
    expect(rows[1]!.payload.openDrawer).toBe(false);

    // 非现金结账（openDrawer 缺省/false）不凭空添字段
    await enqueue(storeAId, PRINT_BIZ_TYPE.RECEIPT, "BIZ-R-NODRAWER", { openDrawer: false });
    const plain = await tasksOf("BIZ-R-NODRAWER");
    expect(plain).toHaveLength(2);
    expect(plain.every((r) => r.payload.openDrawer === false)).toBe(true);
  });

  it("未配置门店用默认值、默认各 1 份", async () => {
    await enqueue(storeBId, PRINT_BIZ_TYPE.KITCHEN, "BIZ-K-DEFAULT");
    const rows = await tasksOf("BIZ-K-DEFAULT");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.printer_id).toBe(kitchenBId);
    expect(rows[0]!.payload.printSettings).toEqual(PRINT_CONTENT_DEFAULTS);
  });

  it("改配置只影响之后新建的任务：历史任务保留原快照", async () => {
    await request(app)
      .put("/api/v1/print/settings")
      .set(auth(superToken))
      .send({
        storeId: storeAId,
        ...PRINT_CONTENT_DEFAULTS,
        receiptFooter: "新版页脚",
        receiptCopies: 1,
      })
      .expect(200);
    await enqueue(storeAId, PRINT_BIZ_TYPE.RECEIPT, "BIZ-R-2");
    const fresh = await tasksOf("BIZ-R-2");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.payload.printSettings.receiptFooter).toBe("新版页脚");
    const old = await tasksOf("BIZ-R-1");
    expect(old[0]!.payload.printSettings.receiptFooter).toBe(SAVED.receiptFooter);
  });
});
