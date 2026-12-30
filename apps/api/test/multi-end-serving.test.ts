/**
 * 多端联动集成测试：顾客 H5 扫码下单 ↔ 员工 App A / B ↔ KDS 后厨大屏（真实 HTTP + Socket.IO）。
 * 验证同一门店房间下：顾客下单→App+KDS；员工上菜→KDS 保留已上+另一台 App+顾客端；
 * 全部上齐→KDS 下屏；加菜→KDS 重新出现；撤销/取消→自动回流。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES, SOCKET_EVENTS, type KdsTicketEventPayload } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";

const app = createApp();
let httpServer: HttpServer;
let port = 0;
let superToken = "";
let hqId = "";
let storeId = "";
let managerToken = "";
let staffAToken = "";
let staffBToken = "";
let tableId = "";
let signature = "";
let goods1Id = "";
let goods2Id = "";
let seq = 0;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function newEmployee(name: string, role: (typeof ROLE_CODES)[keyof typeof ROLE_CODES]): Promise<string> {
  seq += 1;
  const phone = `136${String(Date.now()).slice(-6)}${String(seq).padStart(2, "0")}`;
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
  const first = await login(created.body.data.employeeNo as string, "Init@123456");
  await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" })
    .expect(200);
  return login(created.body.data.employeeNo as string, "Active@123456");
}

function connectStaff(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = clientIo(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      auth: { token: `Bearer ${token}` },
      reconnection: false,
      timeout: 4000,
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function connectGuest(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = clientIo(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      auth: { token },
      reconnection: false,
      timeout: 4000,
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function onceEvent<T = Record<string, unknown>>(socket: ClientSocket, event: string, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting event: ${event}`));
    }, ms);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

async function kdsTickets(): Promise<Array<{ id: string; items: Array<{ id: string; servedAt?: string | null }> }>> {
  const res = await request(app).get(`/api/v1/kds/tickets?storeId=${storeId}`).set(auth(staffAToken));
  expect(res.status).toBe(200);
  return res.body.data;
}

async function sessionDetail(sessionId: string): Promise<{
  serving: { state: string; total: number; served: number; pending: number };
  orders: Array<{ id: string; items: Array<{ id: string; servedAt?: string | null }> }>;
}> {
  const res = await request(app).get(`/api/v1/table-sessions/${sessionId}`).set(auth(staffAToken));
  expect(res.status).toBe(200);
  return res.body.data;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE consumer_analytics_events, order_items, orders, table_sessions, dining_tables,
       store_goods, goods_scope, goods, categories, stores, org_closure, org_units,
       refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, "Admin@123456");

  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code: "ME_STORE", name: "多端联动测试店", type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const table = await request(app).post(`/api/v1/store/stores/${storeId}/tables`).set(auth(superToken))
    .send({ name: "M01", zone: "大厅", capacity: 4 });
  expect(table.status).toBe(201);
  tableId = table.body.data.id as string;

  managerToken = await newEmployee("多端店长", ROLE_CODES.STORE_MANAGER);
  staffAToken = await newEmployee("多端员工A", ROLE_CODES.STAFF);
  staffBToken = await newEmployee("多端员工B", ROLE_CODES.STAFF);
  await request(app).patch(`/api/v1/store/stores/${storeId}/consumer-settings`).set(auth(managerToken))
    .send({ orderingEnabled: true, allowSelfOpen: true, acceptingOrders: true })
    .expect(200);

  async function newGoods(code: string, name: string, price: number): Promise<string> {
    const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
      code, name, pricingType: "FIXED", unit: "份", guidePrice: price, minPrice: price, maxPrice: price,
    });
    expect(g.status).toBe(201);
    const sg = await request(app).post(`/api/v1/store/stores/${storeId}/goods`).set(auth(superToken))
      .send({ goodsId: g.body.data.id, price });
    expect(sg.status).toBe(201);
    return sg.body.data.id as string;
  }
  goods1Id = await newGoods("ME_G1", "多端测试鱼", 48);
  goods2Id = await newGoods("ME_G2", "多端测试菜", 28);

  const qr = await request(app).get(`/api/v1/table-sessions/qr/${storeId}/tables/${tableId}`).set(auth(managerToken));
  expect(qr.status).toBe(200);
  signature = qr.body.data.signature as string;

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

describe("多端实时联动：顾客 H5 ↔ 员工 App A/B ↔ KDS 大屏", () => {
  it("完整闭环：顾客下单三端同步 → 逐道上菜 → 全上齐 KDS 下屏 → 加菜重现 → 撤销/取消回流", async () => {
    // 1) 顾客扫码进会话，四端连接（两台员工 App、一台 KDS、一台顾客 H5）
    const resolved = await request(app).post("/api/v1/consumer/qr/resolve").send({
      storeId, tableId, signature, clientPlatform: "WECHAT_MINI", partySize: 2,
    });
    expect(resolved.status).toBe(201);
    const sessionId = resolved.body.data.session.id as string;
    const guestToken = resolved.body.data.guestToken as string;

    const appA = await connectStaff(staffAToken);
    const appB = await connectStaff(staffBToken);
    const kds = await connectStaff(managerToken);
    const guest = await connectGuest(guestToken);

    try {
      // 2) 顾客加两道菜并下单 → 两台员工 App 收到新单提醒、KDS 收到新工单、顾客端收到订单/会话事件
      await request(app).post("/api/v1/consumer/cart/items").set(auth(guestToken))
        .send({ opId: "me-cart-1", storeGoodsId: goods1Id, quantity: 1 }).expect(200);
      await request(app).post("/api/v1/consumer/cart/items").set(auth(guestToken))
        .send({ opId: "me-cart-2", storeGoodsId: goods2Id, quantity: 1 }).expect(200);

      const appANew = onceEvent<{ storeId: string; sessionId: string; orderId: string }>(
        appA, SOCKET_EVENTS.CONSUMER_ORDER_CREATED);
      const appBNew = onceEvent<{ storeId: string; sessionId: string; orderId: string }>(
        appB, SOCKET_EVENTS.CONSUMER_ORDER_CREATED);
      const kdsNew = onceEvent<KdsTicketEventPayload>(kds, SOCKET_EVENTS.KDS_TICKET_NEW);
      const guestOrderEvt = onceEvent<{ sessionId: string; orderId: string; status: string }>(
        guest, SOCKET_EVENTS.CONSUMER_ORDER_UPDATED);
      const guestSessionEvt = onceEvent<{ sessionId: string; status: string }>(
        guest, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED);

      const submitted = await request(app).post("/api/v1/consumer/orders").set(auth(guestToken))
        .send({ opId: "me-order-1", remark: "多端联动" });
      expect(submitted.status).toBe(201);
      const orderId = submitted.body.data.order.orderId as string;

      expect(await appANew).toMatchObject({ storeId, sessionId, orderId });
      expect(await appBNew).toMatchObject({ storeId, sessionId, orderId });
      expect(await kdsNew).toMatchObject({ storeId, orderId, status: "CREATED" });
      expect(await guestOrderEvt).toMatchObject({ sessionId, orderId, status: "CREATED" });
      expect(await guestSessionEvt).toMatchObject({ sessionId, status: "OPEN" });

      const kds1 = await kdsTickets();
      const ticket1 = kds1.find((t) => t.id === orderId);
      expect(ticket1?.items).toHaveLength(2);
      expect(ticket1?.items.every((i) => !i.servedAt)).toBe(true);
      const detail1 = await sessionDetail(sessionId);
      expect(detail1.serving).toEqual({ state: "SERVING", total: 2, served: 0, pending: 2 });
      expect((await request(app).get("/api/v1/consumer/session").set(auth(guestToken)))
        .body.data.orders).toHaveLength(1);

      // 3) 员工 App A 勾第一道 → KDS 保留该菜并带 servedAt（大屏置灰划线），App B 与顾客端收到推送
      const firstItemId = ticket1!.items[0]!.id;
      const kdsChanged1 = onceEvent<KdsTicketEventPayload>(kds, SOCKET_EVENTS.KDS_TICKET_CHANGED);
      const appBUpdate1 = onceEvent<{ sessionId: string }>(appB, SOCKET_EVENTS.STORE_SESSION_UPDATED);
      const guestUpdate1 = onceEvent<{ sessionId: string }>(guest, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED);
      const served1 = await request(app)
        .patch(`/api/v1/table-sessions/${sessionId}/served-items`)
        .set(auth(staffAToken))
        .send({ itemIds: [firstItemId], served: true });
      expect(served1.status).toBe(200);
      expect(served1.body.data.serving).toEqual({ state: "SERVING", total: 2, served: 1, pending: 1 });
      expect(await kdsChanged1).toMatchObject({ storeId, orderId });
      expect((await appBUpdate1).sessionId).toBe(sessionId);
      expect((await guestUpdate1).sessionId).toBe(sessionId);

      const kds2 = await kdsTickets();
      const ticket2 = kds2.find((t) => t.id === orderId);
      expect(ticket2?.items).toHaveLength(2); // 已上不隐藏
      expect(ticket2?.items.find((i) => i.id === firstItemId)?.servedAt).toBeTruthy();
      expect(ticket2?.items.find((i) => i.id !== firstItemId)?.servedAt).toBeNull();

      // 4) 员工 App A 勾最后一道 → 已上齐，KDS 该桌下屏；App B 与顾客端收到更新
      const lastItemId = ticket2!.items.find((i) => i.id !== firstItemId)!.id;
      const kdsChanged2 = onceEvent<KdsTicketEventPayload>(kds, SOCKET_EVENTS.KDS_TICKET_CHANGED);
      const appBUpdate2 = onceEvent<{ sessionId: string }>(appB, SOCKET_EVENTS.STORE_SESSION_UPDATED);
      const guestUpdate2 = onceEvent<{ sessionId: string }>(guest, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED);
      const served2 = await request(app)
        .patch(`/api/v1/table-sessions/${sessionId}/served-items`)
        .set(auth(staffAToken))
        .send({ itemIds: [lastItemId], served: true });
      expect(served2.status).toBe(200);
      expect(served2.body.data.serving).toEqual({ state: "SERVED", total: 2, served: 2, pending: 0 });
      await kdsChanged2;
      expect((await appBUpdate2).sessionId).toBe(sessionId);
      expect((await guestUpdate2).sessionId).toBe(sessionId);
      expect((await kdsTickets()).map((t) => t.id)).not.toContain(orderId);
      // 两台员工 App 读到同一份桌台状态
      expect((await sessionDetail(sessionId)).serving).toEqual({
        state: "SERVED", total: 2, served: 2, pending: 0,
      });

      // 5) 员工 App A 加菜 → KDS 重新出现该桌新单，App B 收到现场更新
      const kdsAddNew = onceEvent<KdsTicketEventPayload>(kds, SOCKET_EVENTS.KDS_TICKET_NEW);
      const appBAdd = onceEvent<{ sessionId: string }>(appB, SOCKET_EVENTS.STORE_SESSION_UPDATED);
      const added = await request(app).post("/api/v1/orders").set(auth(staffAToken)).send({
        storeId, dineType: "DINE_IN", tableSessionId: sessionId,
        items: [{ storeGoodsId: goods1Id, quantity: 1 }],
      });
      expect(added.status).toBe(201);
      const addOrderId = added.body.data.id as string;
      expect((await kdsAddNew).orderId).toBe(addOrderId);
      expect((await appBAdd).sessionId).toBe(sessionId);
      const kds3 = await kdsTickets();
      expect(kds3.map((t) => t.id)).toContain(addOrderId);
      expect((await sessionDetail(sessionId)).serving).toEqual({
        state: "SERVING", total: 3, served: 2, pending: 1,
      });

      // 6) 撤销第一道已上 → 自动回出餐中，旧单重新进入 KDS 且该行变为未上
      const kdsUndo = onceEvent<KdsTicketEventPayload>(kds, SOCKET_EVENTS.KDS_TICKET_CHANGED);
      const undone = await request(app)
        .patch(`/api/v1/table-sessions/${sessionId}/served-items`)
        .set(auth(staffAToken))
        .send({ itemIds: [firstItemId], served: false });
      expect(undone.status).toBe(200);
      expect(undone.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 1, pending: 2 });
      await kdsUndo;
      const kds4 = await kdsTickets();
      const reopened = kds4.find((t) => t.id === orderId);
      expect(reopened?.items.find((i) => i.id === firstItemId)?.servedAt).toBeNull();

      // 6b) 撤销最后一道已上 → 旧单全部行都未上，才允许整单取消（已上菜订单禁止整单取消）
      const undone2 = await request(app)
        .patch(`/api/v1/table-sessions/${sessionId}/served-items`)
        .set(auth(staffAToken))
        .send({ itemIds: [lastItemId], served: false });
      expect(undone2.status).toBe(200);
      expect(undone2.body.data.serving).toEqual({ state: "SERVING", total: 3, served: 0, pending: 3 });

      // 7) 取消旧单 → KDS 立即移除旧单（不等轮询）、App B 收到更新；只剩加菜单
      const kdsCancel = onceEvent<KdsTicketEventPayload>(kds, SOCKET_EVENTS.KDS_TICKET_CHANGED);
      const appBCancel = onceEvent<{ sessionId: string }>(appB, SOCKET_EVENTS.STORE_SESSION_UPDATED);
      const cancelled = await request(app).patch(`/api/v1/orders/${orderId}/status`)
        .set(auth(staffAToken)).send({ status: "CANCELLED", reason: "多端测试取消" });
      expect(cancelled.status).toBe(200);
      expect((await kdsCancel).orderId).toBe(orderId);
      expect((await appBCancel).sessionId).toBe(sessionId);
      const kds5 = await kdsTickets();
      expect(kds5.map((t) => t.id)).not.toContain(orderId);
      expect(kds5.map((t) => t.id)).toContain(addOrderId);
      expect((await sessionDetail(sessionId)).serving).toEqual({
        state: "SERVING", total: 1, served: 0, pending: 1,
      });
    } finally {
      appA.disconnect();
      appB.disconnect();
      kds.disconnect();
      guest.disconnect();
    }
  });
});
