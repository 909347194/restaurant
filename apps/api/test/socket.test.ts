/**
 * 集成测试：Socket.IO 实时通道（握手鉴权 / 按门店 Room 隔离 / 订单收款与状态流转推送）。
 * 起真实 HTTP server + initSocket，用 socket.io-client 连接（同源、带 JWT）。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type KdsTicketEventPayload,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port: number;
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let storeGoodsAId = "";

function auth(token: string) { return { Authorization: `Bearer ${token}` }; }
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

/** 建立一个带 token 的客户端连接，等待 connect 事件；READY 事件提前缓存以消除竞态 */
function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const s = clientIo(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      auth: { token: `Bearer ${token}` },
      reconnection: false,
    });
    // READY 在服务端 connection 时立即发，早于 connect resolve——先缓存
    s.once(SOCKET_EVENTS.READY, (payload: { storeIds: string[] }) => {
      (s as ClientSocket & { __ready?: unknown }).__ready = payload;
    });
    s.on("connect", () => resolve(s));
    s.on("connect_error", (err) => reject(err));
  });
}

/** 等待 ready（优先取缓存，避免竞态） */
function waitReady(s: ClientSocket): Promise<{ storeIds: string[] }> {
  const cached = (s as ClientSocket & { __ready?: { storeIds: string[] } }).__ready;
  if (cached) return Promise.resolve(cached);
  return onceEvent(s, SOCKET_EVENTS.READY);
}

/** 等待某个事件到达，带超时 */
function onceEvent<T>(s: ClientSocket, event: string, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.off(event, handler); reject(new Error(`timeout: ${event}`)); }, ms);
    const handler = (payload: T) => { clearTimeout(timer); resolve(payload); };
    s.once(event, handler);
  });
}

async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app).post("/api/v1/store/org-units").set(auth(superToken))
    .send({ code, name, type: "STORE", parentId: hqId });
  const store = await request(app).post("/api/v1/store/stores").set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  return store.body.data.id as string;
}

beforeAll(async () => {
  await pool.query(
    "TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE",
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [seeded.employeeNo]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("SOCK_STORE_A", "Socket测试A店");
  storeBId = await newStore("SOCK_STORE_B", "Socket测试B店");
  const g = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "SOCK_DISH", name: "Socket测试菜", pricingType: "FIXED", unit: "份",
    guidePrice: 30, minPrice: 25, maxPrice: 35,
  });
  const sg = await request(app).post(`/api/v1/store/stores/${storeAId}/goods`).set(auth(superToken))
    .send({ goodsId: g.body.data.id, price: 30 });
  storeGoodsAId = sg.body.data.id as string;

  httpServer = createServer(app);
  await new Promise<void>((resolve) => { httpServer.listen(0, "127.0.0.1", resolve); });
  const addr = httpServer.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  initSocket(httpServer);
});

afterAll(async () => {
  await closeSocket();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe("Socket.IO 网关", () => {
  it("无凭证连接被握手拒绝", async () => {
    await expect(new Promise<void>((resolve, reject) => {
      const s = clientIo(`http://127.0.0.1:${port}`, { transports: ["websocket"], reconnection: false });
      s.on("connect", () => { s.disconnect(); resolve(); });
      s.on("connect_error", (err) => reject(err));
    })).rejects.toThrow();
  });

  it("合法 JWT 连上后收到 ready，且携带可访问门店集合", async () => {
    const s = await connect(superToken);
    try {
      const ready = await waitReady(s);
      expect(ready.storeIds).toContain(storeAId);
      expect(ready.storeIds).toContain(storeBId);
    } finally { s.disconnect(); }
  });

  it("跨店账号 join-store 越权门店被拒（ack=false）", async () => {
    const s = await connect(superToken);
    try {
      const ok = await new Promise<boolean>((resolve) => {
        s.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: "00000000-0000-0000-0000-000000000000" }, (v: boolean) => resolve(v));
      });
      expect(ok).toBe(false);
    } finally { s.disconnect(); }
  });

  it("emitToStore 只推给目标门店 Room，跨店客户端收不到", async () => {
    // 超管跨店：两个客户端都显式 subscribe 到各自门店
    const a = await connect(superToken);
    const b = await connect(superToken);
    try {
      await Promise.all([waitReady(a), waitReady(b)]);
      const joinA = await new Promise<boolean>((resolve) => a.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: storeAId }, resolve));
      const joinB = await new Promise<boolean>((resolve) => b.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: storeBId }, resolve));
      expect(joinA).toBe(true);
      expect(joinB).toBe(true);

      // B 店挂一个监听器，断言它不会收到 A 店事件
      let bGot = false;
      b.on(SOCKET_EVENTS.KDS_TICKET_NEW, () => { bGot = true; });

      const { emitToStore } = await import("../src/infra/socket/socket.gateway.js");
      const got = onceEvent<KdsTicketEventPayload>(a, SOCKET_EVENTS.KDS_TICKET_NEW);
      emitToStore(storeAId, SOCKET_EVENTS.KDS_TICKET_NEW, {
        storeId: storeAId, orderId: "x", orderNo: "SO-TEST", status: "PAID",
      });
      const payload = await got;
      expect(payload.storeId).toBe(storeAId);
      await new Promise((r) => setTimeout(r, 200));
      expect(bGot).toBe(false);
    } finally { a.disconnect(); b.disconnect(); }
  });

  it("落单即出后厨单门店：创建即推 KDS 新单（CREATED），收款后推状态变更（PAID）", async () => {
    const s = await connect(superToken);
    try {
      await waitReady(s);
      await new Promise<boolean>((resolve) => s.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: storeAId }, resolve));
      const createdEvent = onceEvent<KdsTicketEventPayload>(s, SOCKET_EVENTS.KDS_TICKET_NEW);

      const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
        storeId: storeAId, tableNo: "S01",
        items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
      });
      expect(created.status).toBe(201);

      const first = await createdEvent;
      expect(first.storeId).toBe(storeAId);
      expect(first.orderId).toBe(created.body.data.id);
      expect(first.status).toBe("CREATED");
      expect(first.orderNo).toBeTruthy();

      const changedEvent = onceEvent<KdsTicketEventPayload>(s, SOCKET_EVENTS.KDS_TICKET_CHANGED);
      const paid = await request(app).post(`/api/v1/orders/${created.body.data.id}/pay`)
        .set(auth(superToken)).send({ paymentMethod: "CASH", receivedAmount: 1000 });
      expect(paid.status).toBe(200);

      const changed = await changedEvent;
      expect(changed.orderId).toBe(created.body.data.id);
      expect(changed.status).toBe("PAID");
    } finally { s.disconnect(); }
  });

  it("先付后吃门店：未收款不推 KDS，收款成功才推新单（PAID）", async () => {
    const patched = await request(app).patch(`/api/v1/store/stores/${storeAId}`)
      .set(auth(superToken)).send({ kitchenPrintTiming: "ON_PAY" });
    expect(patched.status).toBe(200);
    const s = await connect(superToken);
    try {
      await waitReady(s);
      await new Promise<boolean>((resolve) => s.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: storeAId }, resolve));
      let sawEarlyNew = false;
      const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
        storeId: storeAId, tableNo: "S03",
        items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
      });
      expect(created.status).toBe(201);
      const createdId = created.body.data.id as string;
      s.on(SOCKET_EVENTS.KDS_TICKET_NEW, (p: KdsTicketEventPayload) => {
        if (p.orderId === createdId) sawEarlyNew = true;
      });
      // 给未收款事件一个到达窗口：ON_PAY 门店此处不应收到 KDS 新单
      await new Promise((r) => setTimeout(r, 200));
      expect(sawEarlyNew).toBe(false);

      const pushed = onceEvent<KdsTicketEventPayload>(s, SOCKET_EVENTS.KDS_TICKET_NEW);
      const paid = await request(app).post(`/api/v1/orders/${createdId}/pay`)
        .set(auth(superToken)).send({ paymentMethod: "CASH", receivedAmount: 1000 });
      expect(paid.status).toBe(200);
      const payload = await pushed;
      expect(payload.orderId).toBe(createdId);
      expect(payload.status).toBe("PAID");
    } finally {
      s.disconnect();
      await request(app).patch(`/api/v1/store/stores/${storeAId}`)
        .set(auth(superToken)).send({ kitchenPrintTiming: "ON_ORDER" });
    }
  });

  it("KDS 接单状态流转自动推送变更事件", async () => {
    const s = await connect(superToken);
    try {
      await waitReady(s);
      await new Promise<boolean>((resolve) => s.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: storeAId }, resolve));

      // 先造一张已收款订单（此时也会触发 new 事件，忽略即可）
      const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
        storeId: storeAId, tableNo: "S02",
        items: [{ storeGoodsId: storeGoodsAId, quantity: 1 }],
      });
      await request(app).post(`/api/v1/orders/${created.body.data.id}/pay`)
        .set(auth(superToken)).send({ paymentMethod: "CASH", receivedAmount: 1000 });

      const changed = onceEvent<KdsTicketEventPayload>(s, SOCKET_EVENTS.KDS_TICKET_CHANGED);
      const prepping = await request(app).patch(`/api/v1/orders/${created.body.data.id}/status`)
        .set(auth(superToken)).send({ status: "PREPARING" });
      expect(prepping.status).toBe(200);

      const payload = await changed;
      expect(payload.orderId).toBe(created.body.data.id);
      expect(payload.status).toBe("PREPARING");
    } finally { s.disconnect(); }
  });
});
