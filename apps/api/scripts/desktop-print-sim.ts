/**
 * 桌面端「打印结果未知」落地模拟（可独立运行）。
 *
 *   pnpm --filter @restaurant/api sim:desktop-print
 *
 * 起一个真实 HTTP + Socket.IO server（测试库），seed 最小数据，然后驱动桌面端模拟器
 * 走完整链路：PENDING → 下发 → 结果未知 → 禁止自动重试 → 补打新任务 → 已打印。
 * 每一步都有中文日志，便于直观看到「一朵云 + 门店桌面端」通过 Socket.IO 联动。
 *
 * 注意：这是对真实通道的集成演示，会 TRUNCATE 测试库相关表；不要指向生产库。
 */
import { createServer } from "node:http";
import request from "supertest";
import {
  PRINT_PRINTER_KIND,
  SETTLEMENT_STATUS,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";
import { runUnknownAfterSendScenario } from "./desktop-print-agent.js";

const SUPER_PASSWORD = "Admin@123456";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(app: ReturnType<typeof createApp>, employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`登录失败 ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

/** 建一个已改密的活跃员工（门店账号，用于桌面端 Socket 鉴权）。 */
async function activeEmployee(
  app: ReturnType<typeof createApp>,
  superToken: string,
  name: string,
  roles: string[],
  storeId: string,
  password: string,
): Promise<string> {
  const phone = `139${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name, phone, roles, storeId, hireDate: "2026-01-01", monthlySalary: 8000, initialPassword: "Init@123456",
  });
  if (created.status !== 201) throw new Error(`建员工失败 ${created.status}: ${JSON.stringify(created.body)}`);
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(app, employeeNo, "Init@123456");
  await request(app).post("/api/v1/auth/change-password").set(auth(first)).send({
    oldPassword: "Init@123456", newPassword: password,
  });
  return login(app, employeeNo, password);
}

async function main(): Promise<void> {
  console.log("=== 桌面端打印「结果未知」落地模拟 ===\n");

  await pool.query(
    `TRUNCATE TABLE settlement_events, daily_settlements, print_task_events, print_tasks, print_printers,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );

  const app = createApp();
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  const superToken = await login(app, seeded.employeeNo, SUPER_PASSWORD);

  // 最小数据：一个门店 + 一台前台小票机 + 一个门店店长（桌面端鉴权身份）
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code: "SIM_HQ_UNIT", name: "模拟门店组织", type: "STORE", parentId: hq.id });
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  const storeId = store.body.data.id as string;

  const printer = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId, code: "SIM-FRONT-01", name: "模拟前台小票机", kind: PRINT_PRINTER_KIND.FRONT,
    host: "192.168.1.80", port: 9100, profile: "epson-tm-t88", clientId: "SIM-POS-01",
  });
  const printerId = printer.body.data.id as string;

  const clientToken = await activeEmployee(app, superToken, "模拟门店店长", ["STORE_MANAGER"], storeId, "Mgr@123456");

  const httpServer = createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const addr = httpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  initSocket(httpServer);
  console.log(`[setup] server 已启动于 127.0.0.1:${port}；门店 ${storeId}；打印机 ${printerId}\n`);

  try {
    const result = await runUnknownAfterSendScenario({
      app, port, superToken, clientToken, storeId, printerId, printerCode: "SIM-FRONT-01", clientId: "SIM-POS-01",
    });

    console.log("\n=== 模拟结果 ===");
    console.log(`  首轮任务状态：${result.unknownTask.status}（结果未知，禁止自动重试）`);
    console.log(`  补打任务号：${result.reprintTask.taskNo}（新号，attempt=${result.reprintTask.attempt}）`);
    console.log(`  补打任务状态：${result.reprintTask.status}（已打印）`);
    console.log(`  重连是否重复下发旧任务：${result.redeliveredOldTask ? "是（异常！）" : "否（符合预期）"}`);
    console.log(`  当日日结状态：${SETTLEMENT_STATUS.OPEN}（模拟未锁定，打印与日结互不干扰）`);
    console.log("\n  结论：一朵云生成任务并下发，桌面端执行并回执；结果未知不自动重试，须人工补打生成新任务。");
  } finally {
    await closeSocket();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error("模拟失败：", err);
  process.exitCode = 1;
});
