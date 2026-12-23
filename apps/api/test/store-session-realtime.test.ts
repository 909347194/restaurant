/**
 * 集成测试：桌会话状态变更会广播到本店员工 Room（`store:session:updated`）。
 *
 * 背景：App 现场大盘原先只靠 15s 轮询，开台/结账/清台在别的终端发生后最多延迟 15 秒才可见。
 * 现在后端在会话状态提交后向 store:{storeId} 广播，App 据此失效桌态查询、把轮询降为兜底。
 * 本用例钉住「广播确实发出、载荷够用、不跨店泄露」三条契约。
 */
import { createServer, type Server as HttpServer } from "node:http";
import request from "supertest";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, SOCKET_EVENTS } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { closeRedis } from "../src/infra/cache/redis.client.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let tableAId = "";
let managerAToken = "";
let managerBToken = "";
let httpServer: HttpServer;
let port = 0;
let seq = 0;
const openSockets: ClientSocket[] = [];

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId: string): Promise<string> {
  seq += 1;
  const phone = `137${String(Date.now()).slice(-6)}${String(seq % 100).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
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
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return login(employeeNo, "Active@123456");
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

async function newTable(storeId: string, name: string): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name, capacity: 4 });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

function connectSocket(token: string): Promise<ClientSocket> {
  const socket = clientIo(`http://127.0.0.1:${port}`, {
    transports: ["websocket"],
    auth: { token: `Bearer ${token}` },
    reconnection: false,
  });
  openSockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => reject(err));
  });
}

function onceEvent<T>(socket: ClientSocket, event: string, ms = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, ms);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE table_sessions, dining_tables, stores, org_closure, org_units,
       refresh_tokens, operation_logs, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("RT_A", "实时测试A店");
  storeBId = await newStore("RT_B", "实时测试B店");
  tableAId = await newTable(storeAId, "A01");
  managerAToken = await activeEmployee("实时店长A", ROLE_CODES.STORE_MANAGER, storeAId);
  managerBToken = await activeEmployee("实时店长B", ROLE_CODES.STORE_MANAGER, storeBId);

  httpServer = createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = httpServer.address();
  port = typeof address === "object" && address ? address.port : 0;
  initSocket(httpServer);
});

afterAll(async () => {
  for (const socket of openSockets) socket.disconnect();
  await closeSocket();
  if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await closeRedis();
  await pool.end();
});

describe("桌会话实时广播", () => {
  it("开台 / 结账 / 清台各推一次 store:session:updated，且不跨店发给别的门店", async () => {
    const storeASocket = await connectSocket(managerAToken);
    const storeBSocket = await connectSocket(managerBToken);

    // B 店不应收到 A 店的事件
    const leaked: unknown[] = [];
    storeBSocket.on(SOCKET_EVENTS.STORE_SESSION_UPDATED, (payload) => leaked.push(payload));

    // 开台 → OPEN
    const opened = onceEvent<{ storeId: string; sessionId: string; status: string }>(
      storeASocket,
      SOCKET_EVENTS.STORE_SESSION_UPDATED,
    );
    const created = await request(app)
      .post("/api/v1/table-sessions")
      .set(auth(managerAToken))
      .send({ tableId: tableAId, partySize: 4 });
    expect(created.status).toBe(201);
    const sessionId = created.body.data.id as string;
    expect(await opened).toEqual({ storeId: storeAId, sessionId, status: "OPEN" });

    // 结账 → SETTLED
    const settled = onceEvent<{ status: string }>(storeASocket, SOCKET_EVENTS.STORE_SESSION_UPDATED);
    const settleRes = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/settle`)
      .set(auth(managerAToken));
    expect(settleRes.status).toBe(200);
    expect((await settled).status).toBe("SETTLED");

    // 清台 → CLOSED
    const closed = onceEvent<{ status: string }>(storeASocket, SOCKET_EVENTS.STORE_SESSION_UPDATED);
    const closeRes = await request(app)
      .post(`/api/v1/table-sessions/${sessionId}/close`)
      .set(auth(managerAToken));
    expect(closeRes.status).toBe(200);
    expect((await closed).status).toBe("CLOSED");

    // 给跨店事件留一点到达时间，确认 B 店确实没收到
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(leaked).toEqual([]);
  });
});
