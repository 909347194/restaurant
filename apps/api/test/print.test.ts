/**
 * 集成测试：打印任务管理（任务 B）。
 * 覆盖：设备配置 CRUD / 任务创建 / 状态机合法与非法流转 / 回执幂等 /
 *       发出前失败可重试、发出后无回执转 UNKNOWN 且禁止自动重试 /
 *       人工确认 / 补打生成新任务与审计链 / 越店 403 / 角色门槛。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  PRINT_ACK_RESULT,
  PRINT_BIZ_TYPE,
  PRINT_PRINTER_KIND,
  PRINT_RESOLVE_DECISION,
  PRINT_TASK_STATUS,
  canTransitionPrintTask,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import {
  findTaskStoreByTaskNo,
  handlePrintAck,
  markStaleSentAsUnknown,
} from "../src/modules/print/print.service.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let storeAId = "";
let storeBId = "";
let printerAId = "";
let printerACode = "";

interface LoggedIn { token: string; employeeNo: string }
async function login(employeeNo: string, password: string): Promise<LoggedIn> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  expect(res.status).toBe(200);
  return { token: res.body.data.accessToken as string, employeeNo };
}
function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** 建一个已改密、属于指定门店的活跃员工，返回其令牌。 */
async function activeEmployee(name: string, roles: string[], storeId: string | null, password: string): Promise<string> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, ...(storeId ? { storeId } : {}),
    hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app).post("/api/v1/auth/change-password").set(auth(first.token)).send({
    oldPassword: "Init@123456", newPassword: password,
  });
  expect(changed.status).toBe(200);
  return (await login(employeeNo, password)).token;
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name: `${name}组织`, type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}

let hqId = "";
let storeManagerA: string;
let storeManagerB: string;
let financeToken: string;
let staffToken: string;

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

  storeAId = await newStore("PRN_A", "打印测试A店");
  storeBId = await newStore("PRN_B", "打印测试B店");

  // A 店一台前台机
  printerACode = "PRN-A-FRONT";
  const printer = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId: storeAId,
    code: printerACode,
    name: "A店前台小票机",
    kind: PRINT_PRINTER_KIND.FRONT,
    host: "192.168.1.50",
    port: 9100,
    profile: "epson-tm-t88",
    clientId: "POS-A-01",
  });
  expect(printer.status).toBe(201);
  printerAId = printer.body.data.id as string;

  storeManagerA = await activeEmployee("打印A店长", ["STORE_MANAGER"], storeAId, "Mgr@123456");
  storeManagerB = await activeEmployee("打印B店长", ["STORE_MANAGER"], storeBId, "Mgr@123456");
  financeToken = await activeEmployee("打印财务", ["FINANCE"], null, "Fin@123456");
  staffToken = await activeEmployee("打印员工", ["STAFF"], storeAId, "Stf@123456");
});

/** 通过 API 建一张 PENDING 任务（走 controller，会尝试 push 但无在线客户端则保持 PENDING） */
async function createTask(storeId = storeAId, printerId = printerAId, bizNo = `BIZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`): Promise<any> {
  const res = await request(app).post("/api/v1/print/tasks").set(auth(superToken)).send({
    storeId,
    printerId,
    bizType: PRINT_BIZ_TYPE.RECEIPT,
    bizNo,
    templateId: "receipt-default",
    payload: { amount: 12.5, items: [{ name: "咖啡", qty: 1 }] },
  });
  expect(res.status).toBe(201);
  return res.body.data;
}

describe("打印设备配置", () => {
  it("同店编码重复拒绝；财务/员工无写权限", async () => {
    const dup = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
      storeId: storeAId, code: printerACode, name: "重复", kind: PRINT_PRINTER_KIND.FRONT,
    });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(ERROR_CODES.CONFLICT);

    const byFinance = await request(app).post("/api/v1/print/printers").set(auth(financeToken)).send({
      storeId: storeAId, code: "X", name: "X", kind: PRINT_PRINTER_KIND.FRONT,
    });
    expect(byFinance.status).toBe(403);
  });

  it("B 店长不能给 A 店建设备（越店 403）", async () => {
    const res = await request(app).post("/api/v1/print/printers").set(auth(storeManagerB)).send({
      storeId: storeAId, code: "CROSS", name: "越店", kind: PRINT_PRINTER_KIND.FRONT,
    });
    expect(res.status).toBe(403);
  });

  it("停用/启用设备（patch status）", async () => {
    const off = await request(app).patch(`/api/v1/print/printers/${printerAId}`).set(auth(superToken)).send({ status: "DISABLED" });
    expect(off.status).toBe(200);
    expect(off.body.data.status).toBe("DISABLED");
    const on = await request(app).patch(`/api/v1/print/printers/${printerAId}`).set(auth(superToken)).send({ status: "ENABLED" });
    expect(on.status).toBe(200);
    expect(on.body.data.status).toBe("ENABLED");
  });
});

describe("打印任务状态机", () => {
  it("状态流转表：合法流转通过、非法流转拒绝", () => {
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.PENDING, PRINT_TASK_STATUS.SENT)).toBe(true);
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.SENT, PRINT_TASK_STATUS.PRINTED)).toBe(true);
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.SENT, PRINT_TASK_STATUS.UNKNOWN)).toBe(true);
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.UNKNOWN, PRINT_TASK_STATUS.PRINTED)).toBe(true); // 人工
    // 非法：终态不可再流转；PENDING 不能直接 PRINTED
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.PRINTED, PRINT_TASK_STATUS.PENDING)).toBe(false);
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.UNKNOWN, PRINT_TASK_STATUS.SENT)).toBe(false);
    expect(canTransitionPrintTask(PRINT_TASK_STATUS.PENDING, PRINT_TASK_STATUS.PRINTED)).toBe(false);
  });

  it("新任务为 PENDING，单号格式 PT-日期-6位", async () => {
    const task = await createTask();
    expect(task.status).toBe(PRINT_TASK_STATUS.PENDING);
    expect(task.taskNo).toMatch(/^PT-\d{8}-\d{6}$/);
    expect(task.attempt).toBe(1);
    expect(task.payload.amount).toBe(12.5);
  });

  it("发出前失败（FAILED_BEFORE_PRINT）回 PENDING 自动重试，retryCount+1", async () => {
    const task = await createTask();
    // 模拟下发：直接把状态推进到 SENT（真实链路由 register 触发 dispatchPending）
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [task.taskNo]);
    const ack = await handlePrintAck({
      taskNo: task.taskNo,
      result: PRINT_ACK_RESULT.FAILED_BEFORE_PRINT,
      reason: "打印机离线",
    });
    expect(ack.status).toBe(PRINT_TASK_STATUS.PENDING);
    expect(ack.retryCount).toBe(1);
  });

  it("结果未知（UNKNOWN_AFTER_SEND）转 UNKNOWN 且禁止自动重试——重复回执幂等", async () => {
    const task = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [task.taskNo]);
    const ack = await handlePrintAck({
      taskNo: task.taskNo,
      result: PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND,
    });
    expect(ack.status).toBe(PRINT_TASK_STATUS.UNKNOWN);

    // 关键回归：未知任务再次收到任何回执都不改变状态（禁止自动重试）
    const again = await handlePrintAck({
      taskNo: task.taskNo,
      result: PRINT_ACK_RESULT.PRINTED,
    });
    expect(again.status).toBe(PRINT_TASK_STATUS.UNKNOWN);
    const statusRows = await pool.query<{ status: string }>(
      "SELECT status FROM print_tasks WHERE task_no=$1", [task.taskNo],
    );
    expect(statusRows.rows[0]?.status).toBe(PRINT_TASK_STATUS.UNKNOWN);
  });

  it("重连补发只补 PENDING：超时扫描不碰 UNKNOWN，只把超时 SENT 转 UNKNOWN", async () => {
    const unknownTask = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [unknownTask.taskNo]);
    await handlePrintAck({ taskNo: unknownTask.taskNo, result: PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND });

    const sentTask = await createTask();
    // 造一条 2 分钟前的 SENT（超时阈值 60s）
    await pool.query(
      "UPDATE print_tasks SET status='SENT', dispatched_at=now() - interval '2 minutes' WHERE task_no=$1",
      [sentTask.taskNo],
    );

    const changed = await markStaleSentAsUnknown();
    expect(changed).toContain(sentTask.taskNo);

    const rows = await pool.query<{ task_no: string; status: string }>(
      "SELECT task_no, status FROM print_tasks WHERE task_no = ANY($1::text[])",
      [[unknownTask.taskNo, sentTask.taskNo]],
    );
    const byNo = new Map(rows.rows.map((r) => [r.task_no, r.status]));
    expect(byNo.get(unknownTask.taskNo)).toBe(PRINT_TASK_STATUS.UNKNOWN); // 保持未知，未被重投
    expect(byNo.get(sentTask.taskNo)).toBe(PRINT_TASK_STATUS.UNKNOWN); // 超时转未知
  });

  it("人工确认结果未知任务：PRINTED 终态，重复确认 409", async () => {
    const task = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [task.taskNo]);
    await handlePrintAck({ taskNo: task.taskNo, result: PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND });

    const ok = await request(app).post(`/api/v1/print/tasks/${task.id}/resolve`).set(auth(superToken))
      .send({ decision: PRINT_RESOLVE_DECISION.PRINTED, note: "店员确认已出纸" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe(PRINT_TASK_STATUS.PRINTED);

    const again = await request(app).post(`/api/v1/print/tasks/${task.id}/resolve`).set(auth(superToken))
      .send({ decision: PRINT_RESOLVE_DECISION.FAILED, note: "再确认" });
    expect(again.status).toBe(409);
  });

  it("打印成功回执（PRINTED）推进终态", async () => {
    const task = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [task.taskNo]);
    const ack = await handlePrintAck({ taskNo: task.taskNo, result: PRINT_ACK_RESULT.PRINTED });
    expect(ack.status).toBe(PRINT_TASK_STATUS.PRINTED);
    expect(ack.printedAt).toBeTruthy();
  });
});

describe("补打审批", () => {
  it("补打生成新任务（新 task_no、attempt+1、root 链），原任务审计可读", async () => {
    const source = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [source.taskNo]);
    await handlePrintAck({ taskNo: source.taskNo, result: PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND });

    const res = await request(app).post(`/api/v1/print/tasks/${source.id}/reprint`).set(auth(superToken))
      .send({ note: "顾客联撕坏" });
    expect(res.status).toBe(200);
    const created = res.body.data;
    expect(created.taskNo).not.toBe(source.taskNo); // 新幂等键
    expect(created.attempt).toBe(2);
    expect(created.status).toBe(PRINT_TASK_STATUS.PENDING);
    expect(created.rootTaskId).toBe(source.id);

    // 原任务时间线含补打去向
    const detail = await request(app).get(`/api/v1/print/tasks/${source.id}`).set(auth(superToken));
    expect(detail.status).toBe(200);
    const reasons = (detail.body.data.events as Array<{ reason: string }>).map((e) => e.reason);
    expect(reasons.some((r) => r.includes("补打"))).toBe(true);
  });

  it("仅 UNKNOWN/FAILED 可补打：PENDING 任务补打 409", async () => {
    const task = await createTask(); // PENDING
    const res = await request(app).post(`/api/v1/print/tasks/${task.id}/reprint`).set(auth(superToken)).send({});
    expect(res.status).toBe(409);
  });
});

describe("权限与数据范围", () => {
  it("财务/员工访问打印任务 403；B 店长查 A 店任务 403", async () => {
    expect((await request(app).get("/api/v1/print/tasks").set(auth(financeToken))).status).toBe(403);
    expect((await request(app).get("/api/v1/print/tasks").set(auth(staffToken))).status).toBe(403);

    const task = await createTask(storeAId, printerAId);
    expect((await request(app).get(`/api/v1/print/tasks/${task.id}`).set(auth(storeManagerB))).status).toBe(403);
  });

  it("回执越店校验：findTaskStoreByTaskNo 返回正确门店", async () => {
    const task = await createTask(storeAId, printerAId);
    expect(await findTaskStoreByTaskNo(task.taskNo)).toBe(storeAId);
    expect(await findTaskStoreByTaskNo("PT-NOT-EXIST")).toBeNull();
  });
});
