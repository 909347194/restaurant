/**
 * 集成测试：同一桌多人扫码实时同步（真实 HTTP server + Socket.IO + socket.io-client）。
 * 覆盖：同桌复用一个会话 / 两游客进同房间 / 购物车实时广播与合并 / 幂等重放不重复累加 /
 *       下单广播与会话同步 / 跨游客同 opId 幂等 / 并发下单只成交一单 / 门店配置与菜单变更广播 /
 *       断线重连后仍可凭原令牌读取最新共享状态。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ERROR_CODES, ROLE_CODES, SOCKET_EVENTS } from "@restaurant/shared";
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
let hqId = "";
let storeId = "";
let tableId = "";
let signature = "";
let fixedGoodsId = "";
let fixedSgId = "";

let rootSeq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeManager(name: string, targetStoreId: string): Promise<string> {
  rootSeq += 1;
  const phone = `137${String(Date.now()).slice(-6)}${String(rootSeq).padStart(2, "0")}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [ROLE_CODES.STORE_MANAGER],
      storeId: targetStoreId,
      hireDate: "2026-01-01",
      monthlySalary: 9000,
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

function resolveQr(partySize?: number) {
  return request(app).post("/api/v1/consumer/qr/resolve").send({
    storeId,
    tableId,
    signature,
    clientPlatform: "WECHAT_MINI",
    ...(partySize ? { partySize } : {}),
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
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("socket connect timeout"));
    }, 5000);
    socket.once("connect", () => {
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

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE consumer_service_requests, consumer_analytics_events,
       table_sessions, dining_tables, store_goods, goods_scope, goods, categories,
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
    .send({ code: "SYNC_A", name: "同桌同步测试店", type: "STORE", parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post("/api/v1/store/stores")
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const table = await request(app)
    .post(`/api/v1/store/stores/${storeId}/tables`)
    .set(auth(superToken))
    .send({ name: "D08", capacity: 6 });
  expect(table.status).toBe(201);
  tableId = table.body.data.id as string;

  managerToken = await activeManager("同步测试店长", storeId);
  await request(app)
    .patch(`/api/v1/store/stores/${storeId}/consumer-settings`)
    .set(auth(managerToken))
    .send({ orderingEnabled: true, allowSelfOpen: true, acceptingOrders: true })
    .expect(200);

  const goods = await request(app)
    .post("/api/v1/store/goods")
    .set(auth(superToken))
    .send({
      code: "SYNC_FIXED",
      name: "同桌同步招牌菜",
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 38,
      minPrice: 30,
      maxPrice: 50,
    });
  expect(goods.status).toBe(201);
  fixedGoodsId = goods.body.data.id as string;
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: fixedGoodsId, price: 38 });
  expect(sg.status).toBe(201);
  fixedSgId = sg.body.data.id as string;

  const qr = await request(app)
    .get(`/api/v1/table-sessions/qr/${storeId}/tables/${tableId}`)
    .set(auth(managerToken));
  expect(qr.status).toBe(200);
  signature = qr.body.data.signature as string;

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

describe("同一桌多人扫码实时同步", () => {
  let sessionId = "";
  let guest1Token = "";
  let guest2Token = "";
  let guest1Id = "";
  let guest2Id = "";
  let socket1: ClientSocket;
  let socket2: ClientSocket;

  it("两人扫码加入同一个 OPEN 会话，各自持独立游客令牌并进入同一实时房间", async () => {
    const first = await resolveQr(2);
    expect(first.status).toBe(201);
    expect(first.body.data.created).toBe(true);
    sessionId = first.body.data.session.id as string;
    guest1Token = first.body.data.guestToken as string;
    guest1Id = first.body.data.guestId as string;

    const second = await resolveQr(2);
    expect(second.status).toBe(200);
    expect(second.body.data.created).toBe(false);
    expect(second.body.data.session.id).toBe(sessionId);
    guest2Token = second.body.data.guestToken as string;
    guest2Id = second.body.data.guestId as string;
    expect(guest2Id).not.toBe(guest1Id);
    expect(guest2Token).not.toBe(guest1Token);

    socket1 = await connectGuest(guest1Token);
    socket2 = await connectGuest(guest2Token);
    expect(socket1.connected).toBe(true);
    expect(socket2.connected).toBe(true);
  });

  it("游客1加购 → 游客2实时收到购物车变更事件并读到同一购物车；游客2追加同款自动合并", async () => {
    const eventForGuest2 = onceEvent(socket2, SOCKET_EVENTS.CONSUMER_CART_UPDATED);
    const added1 = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-add-1", storeGoodsId: fixedSgId, quantity: 1 });
    expect(added1.status).toBe(200);
    expect(added1.body.data.itemCount).toBe(1);
    const evt2 = await eventForGuest2;
    expect(evt2).toMatchObject({ storeId, sessionId });
    expect(typeof (evt2 as { version?: number }).version).toBe("number");

    const cart2 = await request(app).get("/api/v1/consumer/cart").set(auth(guest2Token));
    expect(cart2.status).toBe(200);
    expect(cart2.body.data.itemCount).toBe(1);
    expect(cart2.body.data.items[0]).toMatchObject({ storeGoodsId: fixedSgId, quantity: 1 });

    const eventForGuest1 = onceEvent(socket1, SOCKET_EVENTS.CONSUMER_CART_UPDATED);
    const added2 = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest2Token))
      .send({ opId: "sync-add-2", storeGoodsId: fixedSgId, quantity: 1 });
    expect(added2.status).toBe(200);
    expect(added2.body.data.itemCount).toBe(2);
    expect(added2.body.data.items).toHaveLength(1);
    await eventForGuest1;

    const cart1 = await request(app).get("/api/v1/consumer/cart").set(auth(guest1Token));
    expect(cart1.body.data.items[0]).toMatchObject({ quantity: 2 });
  });

  it("游客2改数量 → 游客1实时感知；同 opId 网络重试不重复累加", async () => {
    const cart = await request(app).get("/api/v1/consumer/cart").set(auth(guest1Token));
    const itemId = cart.body.data.items[0].id as string;

    const eventForGuest1 = onceEvent(socket1, SOCKET_EVENTS.CONSUMER_CART_UPDATED);
    const updated = await request(app)
      .patch(`/api/v1/consumer/cart/items/${itemId}`)
      .set(auth(guest2Token))
      .send({ opId: "sync-upd-1", quantity: 3 });
    expect(updated.status).toBe(200);
    expect(updated.body.data.items[0].quantity).toBe(3);
    await eventForGuest1;
    const cart1 = await request(app).get("/api/v1/consumer/cart").set(auth(guest1Token));
    expect(cart1.body.data.items[0].quantity).toBe(3);

    // 模拟客户端超时重试：同一 opId 重复提交，服务端应返回当前购物车且不重复累加
    const retry = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-retry-1", storeGoodsId: fixedSgId, quantity: 1 });
    expect(retry.status).toBe(200);
    const retryAgain = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-retry-1", storeGoodsId: fixedSgId, quantity: 1 });
    expect(retryAgain.status).toBe(200);
    expect(retryAgain.body.data.itemCount).toBe(retry.body.data.itemCount);
    expect(retryAgain.body.data.items[0].quantity).toBe(4);
  });

  it("游客1下单 → 游客2实时收到订单/会话/购物车事件，读到同一订单且购物车清空；跨游客同 opId 幂等", async () => {
    const orderEvent = onceEvent(socket2, SOCKET_EVENTS.CONSUMER_ORDER_UPDATED);
    const sessionEvent = onceEvent(socket2, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED);
    const cartEvent = onceEvent(socket2, SOCKET_EVENTS.CONSUMER_CART_UPDATED);

    const submitted = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guest1Token))
      .send({ opId: "sync-order-1", remark: "同桌一起" });
    expect(submitted.status).toBe(201);
    const order = submitted.body.data.order as { orderId: string; orderNo: string; roundNo: number; totalAmount: number };
    expect(order).toMatchObject({ roundNo: 1, totalAmount: 152 });

    const evtOrder = await orderEvent;
    expect(evtOrder).toMatchObject({ orderId: order.orderId, orderNo: order.orderNo, status: "CREATED" });
    await sessionEvent;
    await cartEvent;

    const session2 = await request(app).get("/api/v1/consumer/session").set(auth(guest2Token));
    expect(session2.status).toBe(200);
    expect(session2.body.data.orders).toHaveLength(1);
    expect(session2.body.data.orders[0]).toMatchObject({ orderId: order.orderId, totalAmount: 152 });
    expect(session2.body.data.totals.unpaidAmount).toBe(152);
    const cart2 = await request(app).get("/api/v1/consumer/cart").set(auth(guest2Token));
    expect(cart2.body.data.items).toHaveLength(0);

    // 游客2拿同一 opId 重放（例如代付/重试场景）：返回同一订单，不生成第二轮
    const replay = await request(app)
      .post("/api/v1/consumer/orders")
      .set(auth(guest2Token))
      .send({ opId: "sync-order-1", remark: "同桌一起" });
    expect(replay.status).toBe(201);
    expect(replay.body.data.order.orderNo).toBe(order.orderNo);
    expect(replay.body.data.session.orders).toHaveLength(1);
  });

  it("两人同时提交订单：会话行锁串行，只成交一单，另一人收到购物车为空", async () => {
    const added = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-race-add", storeGoodsId: fixedSgId, quantity: 1 });
    expect(added.status).toBe(200);

    const [r1, r2] = await Promise.all([
      request(app).post("/api/v1/consumer/orders").set(auth(guest1Token)).send({ opId: "sync-race-1" }),
      request(app).post("/api/v1/consumer/orders").set(auth(guest2Token)).send({ opId: "sync-race-2" }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const failed = r1.status === 409 ? r1 : r2;
    expect(failed.body.code).toBe(ERROR_CODES.CART_EMPTY);

    const session = await request(app).get("/api/v1/consumer/session").set(auth(guest1Token));
    expect(session.body.data.orders).toHaveLength(2);
    expect(session.body.data.orders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ roundNo: 1, isAddOn: false, totalAmount: 152 }),
        expect.objectContaining({ roundNo: 2, isAddOn: true, totalAmount: 38 }),
      ]),
    );
  });

  it("门店配置与菜单变更实时广播到同桌两人", async () => {
    const storeEvents = Promise.all([
      onceEvent(socket1, SOCKET_EVENTS.CONSUMER_STORE_UPDATED),
      onceEvent(socket2, SOCKET_EVENTS.CONSUMER_STORE_UPDATED),
    ]);
    const saved = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/consumer-settings`)
      .set(auth(superToken))
      .send({ announcement: "多人同步测试公告" });
    expect(saved.status).toBe(200);
    const [e1, e2] = await storeEvents;
    expect(e1).toMatchObject({ storeId });
    expect(e2).toMatchObject({ storeId });
    const session2 = await request(app).get("/api/v1/consumer/session").set(auth(guest2Token));
    expect(session2.body.data.settings.announcement).toBe("多人同步测试公告");

    const menuEvents = Promise.all([
      onceEvent(socket1, SOCKET_EVENTS.CONSUMER_MENU_CHANGED),
      onceEvent(socket2, SOCKET_EVENTS.CONSUMER_MENU_CHANGED),
    ]);
    const soldOut = await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${fixedSgId}`)
      .set(auth(superToken))
      .send({ status: "SOLD_OUT" });
    expect(soldOut.status).toBe(200);
    await menuEvents;
    const menu2 = await request(app).get("/api/v1/consumer/menu").set(auth(guest2Token));
    const item = (menu2.body.data.items as Array<Record<string, unknown>>).find(
      (i) => i.storeGoodsId === fixedSgId,
    );
    expect(item).toMatchObject({ soldOut: true, orderable: false });
  });

  it("游客2断线期间游客1继续操作，重连后仍凭原令牌读取到最新共享会话", async () => {
    socket2.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const added = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-offline-add", storeGoodsId: fixedSgId, quantity: 1 });
    // 此时菜品已沽清，加购应被拒；恢复在售后再加购，模拟断线期间的数据变化
    expect(added.status).toBe(400);

    await request(app)
      .patch(`/api/v1/store/stores/${storeId}/goods/${fixedSgId}`)
      .set(auth(superToken))
      .send({ status: "ON_SALE" })
      .expect(200);
    const addedAfterRestore = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-offline-add-2", storeGoodsId: fixedSgId, quantity: 2 });
    expect(addedAfterRestore.status).toBe(200);
    expect(addedAfterRestore.body.data.itemCount).toBe(2);

    const socket2b = await connectGuest(guest2Token);
    const cart2 = await request(app).get("/api/v1/consumer/cart").set(auth(guest2Token));
    expect(cart2.body.data.itemCount).toBe(2);
    expect(cart2.body.data.items[0]).toMatchObject({ storeGoodsId: fixedSgId, quantity: 2 });

    // 重连后的新连接仍在同一个会话房间，能收到后续实时事件
    const eventAfterReconnect = onceEvent<{ actorGuestId?: string | null; reason?: string }>(
      socket1,
      SOCKET_EVENTS.CONSUMER_CART_UPDATED,
    );
    const clear = await request(app)
      .delete("/api/v1/consumer/cart?opId=sync-clear-1")
      .set(auth(guest2Token));
    expect(clear.status).toBe(200);
    expect(clear.body.data.items).toHaveLength(0);
    const clearEvent = await eventAfterReconnect;
    expect(clearEvent).toMatchObject({ actorGuestId: guest2Id, reason: "CART_CHANGED" });
    socket2b.disconnect();
  });

  it("同桌修改用餐人数：返回最新会话并广播给同桌，非法人数被拒", async () => {
    // 前一个用例模拟了游客2断线，这里用同一令牌重新连入验证仍在同桌会话房间
    const liveGuest2 = await connectGuest(guest2Token);
    try {
      const eventForGuest2 = onceEvent<{ actorGuestId?: string | null }>(
        liveGuest2,
        SOCKET_EVENTS.CONSUMER_SESSION_UPDATED,
      );
      const updated = await request(app)
        .patch("/api/v1/consumer/session/party-size")
        .set(auth(guest1Token))
        .send({ partySize: 5 });
      expect(updated.status).toBe(200);
      expect(updated.body.data.partySize).toBe(5);
      const evt = await eventForGuest2;
      expect(evt.actorGuestId).toBe(guest1Id);

      const session2 = await request(app).get("/api/v1/consumer/session").set(auth(guest2Token));
      expect(session2.body.data.partySize).toBe(5);

      // 人数未变化不重复广播，避免同桌收到无意义的协同提示
      let unchangedEvents = 0;
      const countUnchanged = () => {
        unchangedEvents += 1;
      };
      liveGuest2.on(SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, countUnchanged);
      const sameAgain = await request(app)
        .patch("/api/v1/consumer/session/party-size")
        .set(auth(guest1Token))
        .send({ partySize: 5 });
      expect(sameAgain.status).toBe(200);
      expect(sameAgain.body.data.partySize).toBe(5);
      await new Promise((resolve) => setTimeout(resolve, 150));
      liveGuest2.off(SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, countUnchanged);
      expect(unchangedEvents).toBe(0);

      const invalid = await request(app)
        .patch("/api/v1/consumer/session/party-size")
        .set(auth(guest1Token))
        .send({ partySize: 0 });
      expect(invalid.status).toBe(400);
    } finally {
      liveGuest2.disconnect();
    }
  });

  it("购物车行归属：我加的/同桌加的，多人合并同配置后归属置为共同添加", async () => {
    const addedByGuest2 = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest2Token))
      .send({ opId: "sync-attribution-1", storeGoodsId: fixedSgId, quantity: 1 });
    expect(addedByGuest2.status).toBe(200);
    expect(addedByGuest2.body.data.items[0].addedBySelf).toBe(true);
    const guest1View = await request(app).get("/api/v1/consumer/cart").set(auth(guest1Token));
    expect(guest1View.body.data.items[0].addedBySelf).toBe(false);

    // 游客1追加同配置合并：合并行不再归属单个人，两个视角都为 null（共同添加）
    const merged = await request(app)
      .post("/api/v1/consumer/cart/items")
      .set(auth(guest1Token))
      .send({ opId: "sync-attribution-2", storeGoodsId: fixedSgId, quantity: 1 });
    expect(merged.status).toBe(200);
    expect(merged.body.data.items[0]).toMatchObject({ quantity: 2, addedBySelf: null });
    const guest2View = await request(app).get("/api/v1/consumer/cart").set(auth(guest2Token));
    expect(guest2View.body.data.items[0].addedBySelf).toBeNull();

    await request(app)
      .delete("/api/v1/consumer/cart?opId=sync-attribution-clear")
      .set(auth(guest1Token))
      .expect(200);
  });

  it("呼叫服务员：落库并实时提醒门店员工；同桌 30 秒内重复呼叫去重", async () => {
    const staffSocket = await connectGuest(managerToken);
    try {
      const requestEvent = onceEvent<Record<string, unknown>>(
        staffSocket,
        SOCKET_EVENTS.CONSUMER_SERVICE_REQUESTED,
      );
      const called = await request(app)
        .post("/api/v1/consumer/call-staff")
        .set(auth(guest1Token))
        .send({ note: "需要加餐具" });
      expect(called.status).toBe(201);
      expect(called.body.data.deduped).toBe(false);
      const evt = await requestEvent;
      expect(evt).toMatchObject({
        storeId,
        sessionId,
        requestId: called.body.data.requestId,
        tableName: "D08",
        requestType: "CALL_STAFF",
        note: "需要加餐具",
      });

      let duplicateEvents = 0;
      const countDuplicate = () => {
        duplicateEvents += 1;
      };
      staffSocket.on(SOCKET_EVENTS.CONSUMER_SERVICE_REQUESTED, countDuplicate);
      const repeated = await request(app)
        .post("/api/v1/consumer/call-staff")
        .set(auth(guest2Token))
        .send({});
      expect(repeated.status).toBe(200);
      expect(repeated.body.data).toMatchObject({
        requestId: called.body.data.requestId,
        deduped: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      staffSocket.off(SOCKET_EVENTS.CONSUMER_SERVICE_REQUESTED, countDuplicate);
      expect(duplicateEvents).toBe(0);

      const rows = await pool.query(
        "SELECT COUNT(*)::int AS count FROM consumer_service_requests WHERE table_session_id = $1",
        [sessionId],
      );
      expect(rows.rows[0].count).toBe(1);
    } finally {
      staffSocket.disconnect();
    }
  });

  it("最小埋点：公开扫码失败事件与游客上下文事件均能落库并关联门店/会话", async () => {
    const publicEvent = await request(app)
      .post("/api/v1/consumer/events")
      .send({
        events: [
          {
            name: "scan_resolve_fail",
            platform: "H5",
            props: { code: 404, status: 404 },
            at: new Date().toISOString(),
          },
        ],
      });
    expect(publicEvent.status).toBe(200);
    expect(publicEvent.body.data.accepted).toBe(1);

    const guestEvent = await request(app)
      .post("/api/v1/consumer/events")
      .set(auth(guest1Token))
      .send({
        events: [
          {
            name: "cart_item_added",
            platform: "WECHAT_MINI",
            props: { storeGoodsId: fixedSgId, quantity: 1 },
          },
        ],
      });
    expect(guestEvent.status).toBe(200);
    expect(guestEvent.body.data.accepted).toBe(1);

    const rows = await pool.query(
      `SELECT event_name, store_id, table_session_id, guest_id, platform, props
       FROM consumer_analytics_events ORDER BY created_at ASC`,
    );
    const byName = new Map(rows.rows.map((row) => [row.event_name, row]));
    expect(byName.get("scan_resolve_fail")).toMatchObject({
      store_id: null,
      table_session_id: null,
      platform: "H5",
      props: { code: 404, status: 404 },
    });
    expect(byName.get("cart_item_added")).toMatchObject({
      store_id: storeId,
      table_session_id: sessionId,
      guest_id: guest1Id,
      platform: "WECHAT_MINI",
    });

    // 客户端时钟明显偏差（伪造未来时间）时落服务端当前时间，属性过大/非法字段被拒
    const skewedEvent = await request(app)
      .post("/api/v1/consumer/events")
      .send({
        events: [
          {
            name: "call_staff",
            platform: "H5",
            props: { deduped: false },
            at: "2099-01-01T00:00:00.000Z",
          },
        ],
      });
    expect(skewedEvent.status).toBe(200);
    const skewedRow = await pool.query(
      "SELECT created_at FROM consumer_analytics_events WHERE event_name = 'call_staff' ORDER BY created_at DESC LIMIT 1",
    );
    expect(Math.abs(new Date(skewedRow.rows[0].created_at).getTime() - Date.now())).toBeLessThan(60_000);

    const oversizedProps = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`field${i}`, i]),
    );
    const rejected = await request(app)
      .post("/api/v1/consumer/events")
      .send({ events: [{ name: "call_staff", props: oversizedProps }] });
    expect(rejected.status).toBe(400);
  });

  it("无效游客令牌连接实时通道被拒绝（UNAUTHORIZED）", async () => {
    await expect(connectGuest("invalid-guest-token")).rejects.toThrow(/UNAUTHORIZED/i);
  });
});
