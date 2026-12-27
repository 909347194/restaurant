/**
 * 集成测试：总部侧两个断点的实时闭环（真实 HTTP server + Socket.IO + socket.io-client）。
 * 覆盖：
 * - 门店建采购单 → 总部待办（按数据范围订阅门店 Room）即时收到 purchase:created；
 * - 总部审核入库 → 门店建单端收到 purchase:approved 回音；
 * - 总部锁定/反结日结 → 前厅收到 settlement:lock:changed（只带状态摘要，不含金额/审计）；
 * - 前厅 GET /settlements/today-lock 最小只读：收银员可读本店、越店 403、字段收敛、非法 UUID 400。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ROLE_CODES,
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  beijingBizDate,
  type PurchaseApprovedEventPayload,
  type PurchaseCreatedEventPayload,
  type SettlementLockChangedEventPayload,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port = 0;
let superToken = "";
let managerToken = "";
let staffToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let goodsId = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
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
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: password });
  expect(changed.status).toBe(200);
  return login(employeeNo, password);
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

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = clientIo(`http://127.0.0.1:${port}`, {
      path: "/socket.io",
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
    });
    client.once(SOCKET_EVENTS.READY, () => resolve(client));
    client.once("connect_error", reject);
  });
}

function waitFor<T>(socket: ClientSocket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待事件超时: ${event}`)), 5000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE settlement_events, daily_settlements,
       inventory_count_items, inventory_counts, inventory_movements, inventories,
       purchase_order_items, purchase_orders, payable_payments, payables, suppliers,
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

  storeAId = await newStore("RT_A", "实时测试A店");
  storeBId = await newStore("RT_B", "实时测试B店");

  const g = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "RT_G",
      name: "实时测试菜",
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 20,
      minPrice: 15,
      maxPrice: 25,
    });
  expect(g.status).toBe(201);
  goodsId = g.body.data.id as string;

  managerToken = await activeEmployee("实时店长", [ROLE_CODES.STORE_MANAGER], storeAId, "Mgr@123456");
  staffToken = await activeEmployee("实时收银", [ROLE_CODES.STAFF], storeAId, "Stf@123456");

  httpServer = createServer(app);
  initSocket(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("无法获取测试服务端口");
  port = address.port;
});

afterAll(async () => {
  await closeSocket();
  if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe("采购单建单/审核往返实时提示", () => {
  it("建单广播给门店与按范围订阅的总部；审核入库广播回音给门店", async () => {
    const storeSocket = await connect(managerToken);
    const hqSocket = await connect(superToken);
    try {
      // 跨店账号（超管）不预加入任何 Room，按数据范围显式订阅 A 店
      const joined = await new Promise<boolean>((resolve) => {
        hqSocket.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: storeAId }, resolve);
      });
      expect(joined).toBe(true);

      const storeCreated = waitFor<PurchaseCreatedEventPayload>(storeSocket, SOCKET_EVENTS.PURCHASE_CREATED);
      const hqCreated = waitFor<PurchaseCreatedEventPayload>(hqSocket, SOCKET_EVENTS.PURCHASE_CREATED);

      const created = await request(app)
        .post("/api/v1/stock/purchases")
        .set(auth(managerToken))
        .send({
          storeId: storeAId,
          items: [{ goodsId, quantity: 10, unitCost: 8 }],
        });
      expect(created.status).toBe(201);
      const orderNo = created.body.data.orderNo as string;

      const [a, b] = await Promise.all([storeCreated, hqCreated]);
      expect(a.storeId).toBe(storeAId);
      expect(a.orderNo).toBe(orderNo);
      expect(a.totalAmount).toBe(80);
      expect(b.purchaseOrderId).toBe(a.purchaseOrderId);

      const approved = waitFor<PurchaseApprovedEventPayload>(storeSocket, SOCKET_EVENTS.PURCHASE_APPROVED);
      const res = await request(app)
        .post(`/api/v1/stock/purchases/${created.body.data.id}/approve`)
        .set(auth(superToken));
      expect(res.status).toBe(200);
      const event = await approved;
      expect(event.storeId).toBe(storeAId);
      expect(event.orderNo).toBe(orderNo);
      expect(event.approvedByName).toBeTruthy();
    } finally {
      storeSocket.disconnect();
      hqSocket.disconnect();
    }
  });
});

describe("日结锁定实时同步与前厅最小状态接口", () => {
  it("锁定/反结广播状态摘要（不含金额/审计），前厅收银员可查本店今日锁定态", async () => {
    const staffSocket = await connect(staffToken);
    const today = beijingBizDate();
    try {
      const lockedEvent = waitFor<SettlementLockChangedEventPayload>(
        staffSocket,
        SOCKET_EVENTS.SETTLEMENT_LOCK_CHANGED,
      );
      const lockRes = await request(app)
        .post("/api/v1/settlements/lock")
        .set(auth(superToken))
        .send({ storeId: storeAId, bizDate: today });
      expect(lockRes.status).toBe(201);
      const lockPayload = await lockedEvent;
      expect(lockPayload.storeId).toBe(storeAId);
      expect(lockPayload.bizDate).toBe(today);
      expect(lockPayload.status).toBe("LOCKED");
      expect(lockPayload.lockedByName).toBeTruthy();
      expect(lockPayload).not.toHaveProperty("summary");
      expect(lockPayload).not.toHaveProperty("totalAmount");

      // 普通收银员没有 settlement:read，但可查最小只读状态
      const todayRes = await request(app)
        .get("/api/v1/settlements/today-lock")
        .set(auth(staffToken))
        .query({ storeId: storeAId });
      expect(todayRes.status).toBe(200);
      expect(todayRes.body.data).toEqual({
        storeId: storeAId,
        bizDate: today,
        locked: true,
        lockedAt: lockPayload.lockedAt,
        lockedByName: lockPayload.lockedByName,
      });
      expect(Object.keys(todayRes.body.data).sort()).toEqual(
        ["bizDate", "locked", "lockedAt", "lockedByName", "storeId"].sort(),
      );

      // 越店查询 403；非法 UUID 400
      const cross = await request(app)
        .get("/api/v1/settlements/today-lock")
        .set(auth(staffToken))
        .query({ storeId: storeBId });
      expect(cross.status).toBe(403);
      const bad = await request(app)
        .get("/api/v1/settlements/today-lock")
        .set(auth(staffToken))
        .query({ storeId: "not-a-uuid" });
      expect(bad.status).toBe(400);

      const unlockedEvent = waitFor<SettlementLockChangedEventPayload>(
        staffSocket,
        SOCKET_EVENTS.SETTLEMENT_LOCK_CHANGED,
      );
      const unlockRes = await request(app)
        .post(`/api/v1/settlements/${lockRes.body.data.id}/unlock`)
        .set(auth(superToken))
        .send({ reason: "实时测试反结" });
      expect(unlockRes.status).toBe(200);
      const unlockPayload = await unlockedEvent;
      expect(unlockPayload.status).toBe("OPEN");
      expect(unlockPayload.unlockedByName).toBeTruthy();

      const after = await request(app)
        .get("/api/v1/settlements/today-lock")
        .set(auth(staffToken))
        .query({ storeId: storeAId });
      expect(after.body.data.locked).toBe(false);
      expect(after.body.data.lockedAt).toBeNull();
      expect(after.body.data.lockedByName).toBeNull();
    } finally {
      staffSocket.disconnect();
    }
  });
});
