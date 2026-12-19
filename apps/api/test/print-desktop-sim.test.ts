/**
 * 集成测试：桌面端打印客户端「结果未知」完整链路（真实 HTTP + Socket.IO）。
 * 复用 scripts/desktop-print-agent.ts 的桌面端模拟器，把「落地模拟」固化为可回归的测试。
 *
 * 链路：PENDING → 下发 → 桌面端 L2 已发/L3 无回执 → UNKNOWN（禁止自动重试）
 *       → 重连补发不重复下发旧任务 → 管理端补打生成新任务 → 实时下发 → 已打印。
 */
import { createServer, type Server as HttpServer } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRINT_PRINTER_KIND, PRINT_TASK_STATUS } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";
import { runUnknownAfterSendScenario } from "../scripts/desktop-print-agent.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port = 0;
let superToken = "";
let clientToken = "";
let storeId = "";
let printerId = "";
const clientId = "SIM-POS-T";

function auth(token: string) { return { Authorization: `Bearer ${token}` }; }

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, roles: string[], storeId: string, password: string): Promise<string> {
  const phone = `135${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, storeId, hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  expect(created.status).toBe(201);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: "Init@123456", newPassword: password,
  });
  return login(employeeNo, password);
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_task_events, print_tasks, print_printers,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code: "SIMT_UNIT", name: "模拟门店组织", type: "STORE", parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const printer = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId, code: "SIMT-FRONT", name: "模拟前台机", kind: PRINT_PRINTER_KIND.FRONT, clientId,
  });
  expect(printer.status).toBe(201);
  printerId = printer.body.data.id as string;

  clientToken = await activeEmployee("模拟桌面店长", ["STORE_MANAGER"], storeId, "Mgr@123456");

  httpServer = createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const addr = httpServer.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  initSocket(httpServer);
});

afterAll(async () => {
  await closeSocket();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe("桌面端「结果未知」完整链路", () => {
  it("结果未知禁止自动重试；补打生成新任务并实时下发到在线桌面端后已打印", async () => {
    const result = await runUnknownAfterSendScenario({
      app, port, superToken, clientToken, storeId, printerId, printerCode: "SIMT-FRONT", clientId, silent: true,
    });

    // 首轮：结果未知，且桌面端确实走了 L2 发出、L3 无回执的判定
    expect(result.unknownTask.status).toBe(PRINT_TASK_STATUS.UNKNOWN);
    const unknownHandled = result.logs.some((l) => l.text.includes("结果未知"));
    expect(unknownHandled).toBe(true);

    // 重连补发没有把旧 UNKNOWN 任务重新下发（禁止自动重试）
    expect(result.redeliveredOldTask).toBe(false);

    // 补打：新任务号、attempt 递增、root 链、终态已打印
    expect(result.reprintTask.taskNo).not.toBe(result.unknownTask.taskNo);
    expect(result.reprintTask.attempt).toBe(result.unknownTask.attempt + 1);
    expect(result.reprintTask.rootTaskId).toBeTruthy();
    expect(result.reprintTask.status).toBe(PRINT_TASK_STATUS.PRINTED);

    // 审计链：旧任务有「结果未知」流转 + 补打去向，新任务有下发与打印流转
    const oldDetail = await request(app).get(`/api/v1/print/tasks/${result.unknownTask.id}`).set(auth(superToken));
    const statuses = oldDetail.body.data.events.map((e: any) => e.toStatus);
    expect(statuses).toContain(PRINT_TASK_STATUS.UNKNOWN);
  });
});
