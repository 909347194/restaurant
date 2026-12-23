/**
 * 集成测试：打印任务的 Socket.IO 通道（注册 / 重连补发 / 下发 / 回执 / 越店）。
 * 起真实 HTTP server + initSocket，用 socket.io-client 连接，验证端到端联动而非仅 service 状态变更。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PRINT_ACK_RESULT,
  PRINT_BIZ_TYPE,
  PRINT_PRINTER_KIND,
  PRINT_TASK_STATUS,
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type PrintDispatchPayload,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket, pushPendingToStore } from "../src/infra/socket/socket.gateway.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port: number;
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let printerAId = "";
let printerBId = ""; // A 店第二台打印机（前台机，编码与后厨机不同）
let clientToken = ""; // A 店店长（单店账号，进连自动入 A 店 Room）

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status} for ${employeeNo}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const s = clientIo(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      auth: { token: `Bearer ${token}` },
      reconnection: false,
    });
    s.once(SOCKET_EVENTS.READY, (payload: { storeIds: string[] }) => {
      (s as ClientSocket & { __ready?: unknown }).__ready = payload;
    });
    s.on("connect", () => resolve(s));
    s.on("connect_error", (err) => reject(err));
  });
}

function onceEvent<T>(s: ClientSocket, event: string, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.off(event, handler);
      reject(new Error(`timeout: ${event}`));
    }, ms);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    s.once(event, handler);
  });
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code, name: `${name}组织`, type: "STORE", parentId: hqId });
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  return store.body.data.id as string;
}

async function newActiveEmployee(
  name: string,
  roles: string[],
  storeId: string,
  password: string,
): Promise<string> {
  const phone = `138${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app).post("/api/v1/employees").set(auth(superToken)).send({
    name,
    phone,
    roles,
    storeId,
    hireDate: "2026-01-01",
    monthlySalary: 8000,
    initialPassword: "Init@123456",
  });
  if (created.status !== 201) throw new Error(`create employee failed ${created.status}`);
  const employeeNo = created.body.data.employeeNo as string;
  const firstToken = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(firstToken))
    .send({
      oldPassword: "Init@123456",
      newPassword: password,
    });
  if (changed.status !== 200)
    throw new Error(`change-password failed ${changed.status}: ${JSON.stringify(changed.body)}`);
  return login(employeeNo, password);
}

/** 建一张 PENDING 任务（无在线客户端时保持 PENDING） */
async function createTask(printerId = printerAId, bizType = PRINT_BIZ_TYPE.KITCHEN): Promise<any> {
  const res = await request(app)
    .post("/api/v1/print/tasks")
    .set(auth(superToken))
    .send({
      storeId: storeAId,
      printerId,
      bizType,
      bizNo: `PRN-SOCK-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      templateId: "kitchen-default",
      payload: { dishes: [{ name: "宫保鸡丁", qty: 2 }] },
    });
  expect(res.status).toBe(201);
  return res.body.data;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_task_events, print_tasks, print_printers,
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

  storeAId = await newStore("PSOCK_A", "打印SocketA店");
  storeBId = await newStore("PSOCK_B", "打印SocketB店");
  const printer = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId: storeAId,
    code: "PSOCK-P1",
    name: "A厨单",
    kind: PRINT_PRINTER_KIND.KITCHEN,
    host: "192.168.1.60",
    port: 9100,
    profile: "epson-tm-t88",
    clientId: "KDS-POS-A",
  });
  printerAId = printer.body.data.id as string;
  const printer2 = await request(app).post("/api/v1/print/printers").set(auth(superToken)).send({
    storeId: storeAId,
    code: "PSOCK-P2",
    name: "A前台",
    kind: PRINT_PRINTER_KIND.FRONT,
    host: "192.168.1.61",
    port: 9100,
    profile: "epson-tm-t88",
    clientId: "POS-A",
  });
  printerBId = printer2.body.data.id as string;
  clientToken = await newActiveEmployee(
    "打印Socket店长",
    ["STORE_MANAGER"],
    storeAId,
    "Mgr@123456",
  );

  httpServer = createServer(app);
  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  const addr = httpServer.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  initSocket(httpServer);
});

afterAll(async () => {
  await closeSocket();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe("打印 Socket.IO 通道", () => {
  it("注册打印客户端后重连补发本店 PENDING 任务，回执推进已打印", async () => {
    const task = await createTask();
    expect(task.status).toBe(PRINT_TASK_STATUS.PENDING);

    const s = await connect(clientToken);
    try {
      // 注册客户端，ack 返回补发条数；同时监听下发事件
      const dispatched = onceEvent<PrintDispatchPayload>(s, SOCKET_EVENTS.PRINT_TASK_DISPATCH);
      const ack = await new Promise<{ ok: boolean; dispatched: number }>((resolve) => {
        s.emit(
          SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
          { clientId: "KDS-POS-A", storeId: storeAId },
          resolve,
        );
      });
      expect(ack.ok).toBe(true);
      expect(ack.dispatched).toBeGreaterThanOrEqual(1);

      const payload = await dispatched;
      expect(payload.taskNo).toBe(task.taskNo);
      expect(payload.kind).toBe(PRINT_PRINTER_KIND.KITCHEN);
      expect(payload.printerCode).toBe("PSOCK-P1");
      expect(payload.data.dishes[0].name).toBe("宫保鸡丁");

      // 服务端此时应已把任务置 SENT
      const sent = await request(app).get(`/api/v1/print/tasks/${task.id}`).set(auth(superToken));
      expect(sent.body.data.status).toBe(PRINT_TASK_STATUS.SENT);

      // 门店回报已打印
      const ackResult = await new Promise<{ ok: boolean }>((resolve) => {
        s.emit(
          SOCKET_CLIENT_EVENTS.PRINT_TASK_ACK,
          { taskNo: task.taskNo, result: PRINT_ACK_RESULT.PRINTED },
          resolve,
        );
      });
      expect(ackResult.ok).toBe(true);

      const printed = await request(app)
        .get(`/api/v1/print/tasks/${task.id}`)
        .set(auth(superToken));
      expect(printed.body.data.status).toBe(PRINT_TASK_STATUS.PRINTED);
      expect(printed.body.data.printedAt).toBeTruthy();
    } finally {
      s.disconnect();
    }
  });

  it("跨店伪造回执被拒绝（ack false），任务状态不变", async () => {
    const task = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [
      task.taskNo,
    ]);

    // B 店长连上来，尝试回报 A 店任务
    const bManager = await newActiveEmployee(
      "打印SocketB店长",
      ["STORE_MANAGER"],
      storeBId,
      "Mgr@123456",
    );
    const s = await connect(bManager);
    try {
      const ackResult = await new Promise<{ ok: boolean }>((resolve) => {
        s.emit(
          SOCKET_CLIENT_EVENTS.PRINT_TASK_ACK,
          { taskNo: task.taskNo, result: PRINT_ACK_RESULT.PRINTED },
          resolve,
        );
      });
      expect(ackResult.ok).toBe(false);
      const unchanged = await request(app)
        .get(`/api/v1/print/tasks/${task.id}`)
        .set(auth(superToken));
      expect(unchanged.body.data.status).toBe(PRINT_TASK_STATUS.SENT);
    } finally {
      s.disconnect();
    }
  });

  it("实时下发按 printerCode 精确路由：一单只发声明该编码的一台，不广播不重复", async () => {
    // 两台客户端分别声明后厨机 P1、前台机 P2 编码
    const s1 = await connect(clientToken);
    const s2 = await connect(clientToken);
    try {
      const reg1 = await new Promise<{ ok: boolean; dispatched: number }>((resolve) => {
        s1.emit(
          SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
          { clientId: "POS-CLIENT-1", storeId: storeAId, printerCodes: ["PSOCK-P1"] },
          resolve,
        );
      });
      const reg2 = await new Promise<{ ok: boolean; dispatched: number }>((resolve) => {
        s2.emit(
          SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
          { clientId: "POS-CLIENT-2", storeId: storeAId, printerCodes: ["PSOCK-P2"] },
          resolve,
        );
      });
      expect(reg1.ok).toBe(true);
      expect(reg2.ok).toBe(true);

      const got1: string[] = [];
      const got2: string[] = [];
      s1.on(SOCKET_EVENTS.PRINT_TASK_DISPATCH, (p: PrintDispatchPayload) => got1.push(p.taskNo));
      s2.on(SOCKET_EVENTS.PRINT_TASK_DISPATCH, (p: PrintDispatchPayload) => got2.push(p.taskNo));

      // 后厨任务 → P1，前台任务 → P2
      const kitchen = await createTask(printerAId);
      const receipt = await createTask(printerBId, PRINT_BIZ_TYPE.RECEIPT);
      await pushPendingToStore(storeAId);
      await new Promise((r) => setTimeout(r, 200));

      expect(got1).toEqual([kitchen.taskNo]); // 只声明 P1 的客户端只收到后厨单
      expect(got2).toEqual([receipt.taskNo]); // 只声明 P2 的客户端只收到前台单
      expect(got1).not.toContain(receipt.taskNo);
      expect(got2).not.toContain(kitchen.taskNo);
    } finally {
      s1.disconnect();
      s2.disconnect();
    }
  });

  it("无在线客户端声明目标编码时：任务保持 PENDING，不发也不需要回执", async () => {
    // 建一台没有任何客户端声明编码的打印机任务
    const orphanPrinter = await request(app)
      .post("/api/v1/print/printers")
      .set(auth(superToken))
      .send({
        storeId: storeAId,
        code: "PSOCK-ORPHAN",
        name: "A无人认领",
        kind: PRINT_PRINTER_KIND.KITCHEN,
        host: "192.168.1.62",
        port: 9100,
        profile: "epson-tm-t88",
        clientId: "ORPHAN-POS",
      });
    const task = await createTask(orphanPrinter.body.data.id as string);
    const n = await pushPendingToStore(storeAId);
    expect(n).toBe(0);
    const still = await request(app).get(`/api/v1/print/tasks/${task.id}`).set(auth(superToken));
    expect(still.body.data.status).toBe(PRINT_TASK_STATUS.PENDING);
  });

  it("本实例无在线打印客户端时：push 只广播待打提示，任务保持 PENDING（交给其他实例/重连打印桥拉取）", async () => {
    await new Promise((r) => setTimeout(r, 150)); // 等前序用例断连清理注册表
    const task = await createTask();
    const staff = await connect(clientToken);
    try {
      const hint = onceEvent<{ storeId: string }>(staff, SOCKET_EVENTS.PRINT_TASK_HINT);
      const n = await pushPendingToStore(storeAId);
      expect(n).toBe(0);
      expect((await hint).storeId).toBe(storeAId);
      const still = await request(app).get(`/api/v1/print/tasks/${task.id}`).set(auth(superToken));
      expect(still.body.data.status).toBe(PRINT_TASK_STATUS.PENDING);
    } finally {
      staff.disconnect();
    }
  });

  it("并发 push 同一条 PENDING 任务只置 SENT 一次、只下发一次（条件更新防双发）", async () => {
    await new Promise((r) => setTimeout(r, 150));
    const s = await connect(clientToken);
    try {
      const received: string[] = [];
      s.on(SOCKET_EVENTS.PRINT_TASK_DISPATCH, (p: PrintDispatchPayload) => received.push(p.taskNo));
      const reg = await new Promise<{ ok: boolean; dispatched: number }>((resolve) => {
        s.emit(
          SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
          { clientId: "RACE-CLIENT", storeId: storeAId, printerCodes: ["PSOCK-P1"] },
          resolve,
        );
      });
      expect(reg.ok).toBe(true);
      // 直接写库造 PENDING（人工建单接口会立即 push，测不到并发下发竞争）
      const taskNo = `RACE-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const inserted = await pool.query(
        `INSERT INTO print_tasks (task_no, store_id, printer_id, biz_type, biz_no, template_id, payload)
         VALUES ($1, $2, $3, 'KITCHEN', $1, 'kitchen-default', '{"tableNo":"A1"}'::jsonb) RETURNING id`,
        [taskNo, storeAId, printerAId],
      );
      const [a, b] = await Promise.all([
        pushPendingToStore(storeAId),
        pushPendingToStore(storeAId),
      ]);
      await new Promise((r) => setTimeout(r, 200));
      expect(a + b).toBe(1);
      expect(received.filter((no) => no === taskNo)).toHaveLength(1);
      const row = await pool.query("SELECT status FROM print_tasks WHERE id=$1", [
        inserted.rows[0].id,
      ]);
      expect(row.rows[0].status).toBe(PRINT_TASK_STATUS.SENT);
    } finally {
      s.disconnect();
    }
  });

  it("结果未知回执后，重复注册客户端也不会补发该任务（禁止自动重试）", async () => {
    const task = await createTask();
    await pool.query("UPDATE print_tasks SET status='SENT', dispatched_at=now() WHERE task_no=$1", [
      task.taskNo,
    ]);

    const s1 = await connect(clientToken);
    try {
      await s1.emit(SOCKET_CLIENT_EVENTS.PRINT_TASK_ACK, {
        taskNo: task.taskNo,
        result: PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND,
      });
    } finally {
      s1.disconnect();
    }

    // 重新注册：只补 PENDING，UNKNOWN 任务不应出现在下发里
    const s2 = await connect(clientToken);
    try {
      const received: string[] = [];
      s2.on(SOCKET_EVENTS.PRINT_TASK_DISPATCH, (p: PrintDispatchPayload) =>
        received.push(p.taskNo),
      );
      await new Promise<void>((resolve) => {
        s2.emit(
          SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
          { clientId: "KDS-POS-A", storeId: storeAId },
          () => resolve(),
        );
      });
      await new Promise((r) => setTimeout(r, 200));
      expect(received).not.toContain(task.taskNo);
    } finally {
      s2.disconnect();
    }
  });
});
