/**
 * 集成测试：App 内嵌后厨看板只读令牌的实时通道隔离。
 * - 内嵌令牌可连 Socket，进 KDS 专属 Room 并收到 KDS 工单事件；
 * - 不加入门店员工 Room，收不到门店群语音/打印提示等员工 Room 广播；
 * - 员工登录连接仍能正常收到门店 Room 与 KDS 事件（原行为不回归）。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SOCKET_CLIENT_EVENTS, SOCKET_EVENTS } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import {
  closeSocket,
  emitToKdsStore,
  emitToStore,
  initSocket,
} from "../src/infra/socket/socket.gateway.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port = 0;
let superToken = "";
let hqId = "";
let storeId = "";
let storeGoodsId = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = clientIo(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      auth: { token },
      reconnection: false,
      timeout: 4000,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("socket connect timeout"));
    }, 5000);
    // 服务端连接后立刻发 READY；必须挂好监听再等，避免 connect 与 READY 的竞态
    socket.once(SOCKET_EVENTS.READY, () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

function onceEvent<T = unknown>(socket: ClientSocket, event: string, ms = 3000): Promise<T> {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE kds_embed_ticket_uses, order_items, orders, store_goods, goods_scope, goods, categories,
       stores, org_closure, org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post("/api/v1/store/org-units")
    .set(auth(superToken))
    .send({ code: "KDS_EMBED_STORE", name: "内嵌看板测试店", type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const goods = await request(app).post("/api/v1/store/goods").set(auth(superToken)).send({
    code: "KDS_EMBED_DISH",
    name: "内嵌测试菜",
    pricingType: "FIXED",
    unit: "份",
    guidePrice: 28,
    minPrice: 20,
    maxPrice: 30,
  });
  expect(goods.status).toBe(201);
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goods.body.data.id, price: 28 });
  expect(sg.status).toBe(201);
  storeGoodsId = sg.body.data.id as string;

  httpServer = createServer(app);
  initSocket(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  port = typeof address === "object" && address ? address.port : 0;
});

afterAll(async () => {
  await closeSocket();
  await new Promise<void>((resolve) => httpServer?.close(() => resolve()));
});

async function embedToken(): Promise<string> {
  const issued = await request(app)
    .post("/api/v1/kds/embed-ticket")
    .set(auth(superToken))
    .send({ storeId });
  expect(issued.status).toBe(200);
  const exchanged = await request(app)
    .post("/api/v1/kds/embed-session")
    .send({ ticket: issued.body.data.ticket });
  expect(exchanged.status).toBe(200);
  return exchanged.body.data.token as string;
}

describe("KDS：内嵌看板实时通道隔离", () => {
  it("内嵌连接只进 KDS 专属 Room：收 KDS 事件，不收门店员工 Room 广播", async () => {
    const [embedSocket, staffSocket] = await Promise.all([
      connect(await embedToken()),
      connect(superToken),
    ]);
    try {
      // 超管是跨店账号：进连不预加入任何门店 Room，需 READY 后显式 JOIN_STORE（与管理端/桌面端一致）
      const joined = await new Promise<boolean>((resolve) => {
        staffSocket.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId }, (ok: boolean) =>
          resolve(ok),
        );
      });
      expect(joined).toBe(true);

      // 模拟门店员工 Room 的非 KDS 广播：员工收得到，内嵌看板收不到
      const embedLeaked = new Promise<boolean>((resolve) => {
        embedSocket.once("store:probe", () => resolve(true));
        setTimeout(() => resolve(false), 250);
      });
      const staffGotProbe = onceEvent(staffSocket, "store:probe");
      emitToStore(storeId, "store:probe", { storeId });
      expect(await staffGotProbe).toMatchObject({ storeId });
      expect(await embedLeaked).toBe(false);

      // KDS 事件走双 Room：员工与内嵌看板都收到
      const embedKds = onceEvent<{ storeId: string }>(embedSocket, SOCKET_EVENTS.KDS_CONFIG_CHANGED);
      const staffKds = onceEvent<{ storeId: string }>(staffSocket, SOCKET_EVENTS.KDS_CONFIG_CHANGED);
      emitToKdsStore(storeId, SOCKET_EVENTS.KDS_CONFIG_CHANGED, {
        storeId,
        at: new Date().toISOString(),
      });
      expect((await embedKds).storeId).toBe(storeId);
      expect((await staffKds).storeId).toBe(storeId);

      // 真实下单（落单即出后厨单）触发的 KDS 新单事件也能到达内嵌看板
      const newTicket = onceEvent<{ storeId: string; orderId: string }>(
        embedSocket,
        SOCKET_EVENTS.KDS_TICKET_NEW,
      );
      const created = await request(app).post("/api/v1/orders").set(auth(superToken)).send({
        storeId,
        tableNo: "T01",
        items: [{ storeGoodsId, quantity: 1 }],
      });
      expect(created.status).toBe(201);
      const event = await newTicket;
      expect(event.storeId).toBe(storeId);
      expect(event.orderId).toBe(created.body.data.id);
      await sleep(50);
    } finally {
      embedSocket.disconnect();
      staffSocket.disconnect();
    }
  });

  it("伪造凭证连接被拒；内嵌令牌不能冒用员工接口", async () => {
    const token = await embedToken();
    // 员工接口拒绝内嵌令牌
    const me = await request(app).get("/api/v1/auth/me").set(auth(token));
    expect(me.status).toBe(401);

    // 伪造 token 连接被拒
    await expect(connect("Bearer invalid")).rejects.toThrow(/UNAUTHORIZED/i);
  });
});
