/**
 * 集成测试：顾客桌台聊天 + 门店员工顾客接待（Redis 持久化，不落库；04:00 活跃豁免 sweep）。
 * 覆盖：顾客/员工收发与幂等、Socket 双端广播、员工未读/待回复独立水位、权限隔离、
 *       图片上传/鉴权读取/格式校验、关闭会话只读与关闭事件、sweep 活跃豁免/resetEpoch 与定时计算。
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  ROLE_CODES,
  SOCKET_EVENTS,
  type ApiResponse,
  type ConsumerChatClosedEventPayload,
  type ConsumerChatMessageEventPayload,
  type GuestChatMessage as ConsumerGuestChatMessage,
  type GuestChatMessagesPage,
  type GuestChatState,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { signGuestToken } from "../src/core/auth/guest-jwt.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";
import { closeRedis, getGuestChatRedis } from "../src/infra/cache/redis.client.js";
import {
  __setGuestChatMediaStorageForTest,
  getGuestChatMediaStorage,
  msUntilNextShanghaiReset,
  parseGuestChatResetSchedule,
  resetGuestChatPushState,
  resolveGuestChatPushRecipients,
  runGuestChatPendingMediaReclaim,
  runGuestChatPushJob,
  runGuestChatSweep,
} from "../src/modules/guest-chat/guest-chat.index.js";
import { guestChatStore } from "../src/modules/guest-chat/guest-chat.store.js";
import type { PushMessage } from "../src/modules/notification/notification.push.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port = 0;
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let tableA1Id = "";
let tableA2Id = "";
let sessionA1Id = "";
let sessionA2Id = "";
let managerAToken = "";
let staffA2Token = "";
let staffBToken = "";
let guestA1Token = "";
let guestA1Token2 = "";
let guestA2Token = "";
const openSockets: ClientSocket[] = [];
let seq = 0;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200) {
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId: string): Promise<string> {
  seq += 1;
  const phone = `135${String(Date.now()).slice(-6)}${String(seq % 100).padStart(2, "0")}`;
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

async function openSession(token: string, tableId: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/table-sessions")
    .set(auth(token))
    .send({ tableId, partySize: 4 });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

function fakePng(size = 300, width = 640, height = 480): Buffer {
  const buffer = Buffer.alloc(Math.max(size, 33), 0x51);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function fakeJpeg(size = 256, width = 800, height = 600): Buffer {
  const buffer = Buffer.alloc(Math.max(size, 20), 0x41);
  Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]).copy(buffer, 0);
  buffer.writeUInt16BE(height, 7);
  buffer.writeUInt16BE(width, 9);
  return buffer;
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

function guestTokenFor(sessionId: string, storeId: string, guestId = randomUUID()): string {
  return signGuestToken({ guestId, storeId, sessionId }).token;
}

beforeAll(async () => {
  // Redis 持久化：测试开始前清空顾客聊天键空间，避免上次运行残留影响
  await guestChatStore.resetAll();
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

  storeAId = await newStore("GC_A", "顾客聊天测试A店");
  storeBId = await newStore("GC_B", "顾客聊天测试B店");
  tableA1Id = await newTable(storeAId, "A01");
  tableA2Id = await newTable(storeAId, "A02");

  managerAToken = await activeEmployee("顾客接待店长", ROLE_CODES.STORE_MANAGER, storeAId);
  staffA2Token = await activeEmployee("顾客接待员工二", ROLE_CODES.STAFF, storeAId);
  staffBToken = await activeEmployee("B店员工", ROLE_CODES.STAFF, storeBId);

  sessionA1Id = await openSession(managerAToken, tableA1Id);
  sessionA2Id = await openSession(managerAToken, tableA2Id);
  guestA1Token = guestTokenFor(sessionA1Id, storeAId);
  guestA1Token2 = guestTokenFor(sessionA1Id, storeAId);
  guestA2Token = guestTokenFor(sessionA2Id, storeAId);

  httpServer = createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = httpServer.address();
  port = typeof address === "object" && address ? address.port : 0;
  initSocket(httpServer);
});

afterAll(async () => {
  for (const socket of openSockets) socket.disconnect();
  await closeSocket();
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  await closeRedis();
  await pool.end();
});

describe("顾客桌台聊天（Redis 持久化）", () => {
  let firstMessageId = "";
  let guestMediaId = "";
  let staffMediaId = "";

  it("顾客聊天状态返回本桌信息与 canSend", async () => {
    const res = await request(app)
      .get("/api/v1/consumer/chat")
      .set(auth(guestA1Token));
    expect(res.status).toBe(200);
    const state = res.body.data as GuestChatState;
    expect(state.storeName).toBe("顾客聊天测试A店");
    expect(state.tableName).toBe("A01");
    expect(state.partySize).toBe(4);
    expect(state.status).toBe("OPEN");
    expect(state.canSend).toBe(true);
    expect(state.sessionId).toBe(sessionA1Id);
    expect(state.dayKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof state.resetEpoch).toBe("number");
  });

  it("初始无线程；总部账号被员工接待接口 403", async () => {
    const overview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(managerAToken));
    expect(overview.status).toBe(200);
    expect(overview.body.data).toMatchObject({ threads: [], totalUnread: 0, waitingCount: 0 });

    const hq = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(superToken));
    expect(hq.status).toBe(403);
    expect(hq.body.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("顾客发文本：落内存、幂等、双端 Socket 广播，员工未读/待回复正确", async () => {
    const guestSocket = await connectSocket(guestA1Token);
    const staffSocket = await connectSocket(managerAToken);
    const guestEventP = onceEvent<ConsumerChatMessageEventPayload>(
      guestSocket,
      SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE,
    );
    const staffEventP = onceEvent<{
      storeId: string;
      sessionId: string;
      message: Record<string, unknown>;
    }>(staffSocket, SOCKET_EVENTS.STORE_GUEST_CHAT_MESSAGE);

    const res = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "TEXT", content: "  麻烦加杯水  ", clientMsgId: "c:hello-1" });
    expect(res.status).toBe(201);
    const message = res.body.data as ConsumerGuestChatMessage;
    expect(message.content).toBe("麻烦加杯水");
    expect(message.senderType).toBe("GUEST");
    expect(message.senderName).toBeNull();
    expect(message.senderRoles).toEqual([]);
    expect(message.clientMsgId).toBe("c:hello-1");
    expect(message.replyTo).toBeNull();
    expect(message.media).toBeNull();
    firstMessageId = message.id;

    const guestEvent = await guestEventP;
    expect(guestEvent.storeId).toBe(storeAId);
    expect(guestEvent.sessionId).toBe(sessionA1Id);
    expect(guestEvent.message.id).toBe(message.id);
    const staffEvent = await staffEventP;
    expect(staffEvent.storeId).toBe(storeAId);
    expect(staffEvent.sessionId).toBe(sessionA1Id);
    expect(staffEvent.message).toMatchObject({
      id: message.id,
      sessionId: sessionA1Id,
      tableName: "A01",
      partySize: 4,
      senderType: "GUEST",
      targetSessionId: sessionA1Id,
    });

    // 同 clientMsgId 重试：返回原消息且不重复追加
    const retry = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "TEXT", content: "麻烦加杯水", clientMsgId: "c:hello-1" });
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(message.id);
    expect(await guestChatStore.listMessages(sessionA1Id)).toHaveLength(1);

    const page = await request(app)
      .get("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token2))
      .query({ limit: 30 });
    expect(page.status).toBe(200);
    const pageData = page.body.data as GuestChatMessagesPage;
    expect(pageData.messages.map((m) => m.id)).toEqual([message.id]);
    expect(pageData.hasMore).toBe(false);
    expect(pageData.dayKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(pageData.messages[0]?.seq).toBe(1);

    const overview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(managerAToken));
    expect(overview.status).toBe(200);
    expect(overview.body.data.totalUnread).toBe(1);
    expect(overview.body.data.waitingCount).toBe(1);
    expect(overview.body.data.threads[0]).toMatchObject({
      sessionId: sessionA1Id,
      tableName: "A01",
      partySize: 4,
      unreadCount: 1,
      waitingForReply: true,
      lastMessage: { kind: "TEXT", preview: "麻烦加杯水", senderType: "GUEST" },
    });
  });

  it("图片上传/鉴权读取/格式校验/归属校验", async () => {
    const upload = await request(app)
      .post("/api/v1/consumer/chat/media")
      .set(auth(guestA1Token))
      .field("sessionId", sessionA1Id)
      .attach("file", fakePng(400, 640, 480), { filename: "a.png", contentType: "image/png" });
    expect(upload.status).toBe(201);
    expect(upload.body.data).toMatchObject({ mime: "image/png", width: 640, height: 480 });
    guestMediaId = upload.body.data.mediaId as string;

    const image = await request(app)
      .get(`/api/v1/consumer/chat/media/${guestMediaId}`)
      .set(auth(guestA1Token));
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toContain("image/png");
    expect(image.headers["cache-control"]).toContain("no-store");

    // 未带令牌 401；其他桌顾客 404；跨店员工 404
    expect((await request(app).get(`/api/v1/consumer/chat/media/${guestMediaId}`)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(`/api/v1/consumer/chat/media/${guestMediaId}`)
          .set(auth(guestA2Token))
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/v1/chat/guest/media/${guestMediaId}`)
          .set(auth(staffBToken))
      ).status,
    ).toBe(404);

    // 同店员工可以读取本店媒体
    const staffRead = await request(app)
      .get(`/api/v1/chat/guest/media/${guestMediaId}`)
      .set(auth(staffA2Token));
    expect(staffRead.status).toBe(200);

    // 非图片/伪装文件 40003
    const bad = await request(app)
      .post("/api/v1/consumer/chat/media")
      .set(auth(guestA1Token))
      .attach("file", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), {
        filename: "x.svg",
        contentType: "image/svg+xml",
      });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(ERROR_CODES.GUEST_CHAT_MEDIA_INVALID);

    // 员工上传本桌图片
    const staffUpload = await request(app)
      .post("/api/v1/chat/guest/media")
      .set(auth(managerAToken))
      .field("sessionId", sessionA1Id)
      .attach("file", fakeJpeg(300, 800, 600), { filename: "b.jpg", contentType: "image/jpeg" });
    expect(staffUpload.status).toBe(201);
    expect(staffUpload.body.data).toMatchObject({ mime: "image/jpeg", width: 800, height: 600 });
    staffMediaId = staffUpload.body.data.mediaId as string;

    // 员工媒体顾客也可读；但顾客不能用员工上传的 mediaId 发消息
    const guestReadStaffMedia = await request(app)
      .get(`/api/v1/consumer/chat/media/${staffMediaId}`)
      .set(auth(guestA1Token));
    expect(guestReadStaffMedia.status).toBe(200);

    const wrongOwner = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "IMAGE", mediaId: staffMediaId, clientMsgId: "c:wrong-media" });
    expect(wrongOwner.status).toBe(400);
    expect(wrongOwner.body.code).toBe(ERROR_CODES.GUEST_CHAT_MEDIA_INVALID);

    // 顾客用自己上传的 mediaId 发图片消息
    const imgMsg = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "IMAGE", mediaId: guestMediaId, clientMsgId: "c:img-1" });
    expect(imgMsg.status).toBe(201);
    expect(imgMsg.body.data.media).toMatchObject({ id: guestMediaId, mime: "image/png" });
  });

  it("员工回复：引用校验、图片、双端广播；未读按员工独立，已读清零", async () => {
    const guestSocket = await connectSocket(guestA1Token);
    const staffSocket = await connectSocket(managerAToken);
    const guestEventP = onceEvent<ConsumerChatMessageEventPayload>(
      guestSocket,
      SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE,
    );

    // 不存在的引用 40002
    const badReply = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA1Id,
        kind: "TEXT",
        content: "回复",
        replyToMessageId: randomUUID(),
        clientMsgId: "s:bad-reply",
      });
    expect(badReply.status).toBe(400);
    expect(badReply.body.code).toBe(ERROR_CODES.GUEST_CHAT_INVALID_REPLY);

    // 引用其他桌消息 40002：A02 顾客先发一条
    const a2Msg = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token))
      .send({ kind: "TEXT", content: "A02 的消息", clientMsgId: "c:a2-1" });
    expect(a2Msg.status).toBe(201);
    const crossReply = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA1Id,
        kind: "TEXT",
        content: "串桌引用",
        replyToMessageId: a2Msg.body.data.id,
        clientMsgId: "s:cross-reply",
      });
    expect(crossReply.status).toBe(400);
    expect(crossReply.body.code).toBe(ERROR_CODES.GUEST_CHAT_INVALID_REPLY);

    // 在 A02 事件之后再监听，确保收到的是 A1 的员工回复事件
    const staffEventP = onceEvent<{
      sessionId: string;
      message: { sessionId: string; targetSessionId: string; senderType: string; content: string | null };
    }>(staffSocket, SOCKET_EVENTS.STORE_GUEST_CHAT_MESSAGE);

    const reply = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA1Id,
        kind: "TEXT",
        content: "马上来",
        replyToMessageId: firstMessageId,
        clientMsgId: "s:reply-1",
      });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(reply.body.data).toMatchObject({
      sessionId: sessionA1Id,
      tableName: "A01",
      partySize: 4,
      senderType: "STAFF",
      senderName: "顾客接待店长",
      targetSessionId: sessionA1Id,
      replyToMessageId: firstMessageId,
    });
    expect(reply.body.data.senderEmployeeId).toBeTruthy();
    expect(reply.body.data.replyTo).toMatchObject({
      id: firstMessageId,
      senderType: "GUEST",
      kind: "TEXT",
      content: "麻烦加杯水",
    });

    // 幂等：同 clientMsgId 不重复
    const retry = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA1Id,
        kind: "TEXT",
        content: "马上来",
        clientMsgId: "s:reply-1",
      });
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(reply.body.data.id);

    const [guestEvent, staffEvent] = await Promise.all([guestEventP, staffEventP]);
    expect(guestEvent.message).toMatchObject({
      senderType: "STAFF",
      kind: "TEXT",
      content: "马上来",
    });
    expect(staffEvent.sessionId).toBe(sessionA1Id);
    expect(staffEvent.message).toMatchObject({
      sessionId: sessionA1Id,
      targetSessionId: sessionA1Id,
      senderType: "STAFF",
      content: "马上来",
    });

    // 员工发图消息
    const imgReply = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA1Id,
        kind: "IMAGE",
        mediaId: staffMediaId,
        clientMsgId: "s:img-1",
      });
    expect(imgReply.status).toBe(201);
    expect(imgReply.body.data.media).toMatchObject({ id: staffMediaId, mime: "image/jpeg" });

    // 员工回复后 waitingForReply=false，但未读仍按各员工水位统计
    const managerOverview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(managerAToken));
    const thread = managerOverview.body.data.threads.find(
      (t: { sessionId: string }) => t.sessionId === sessionA1Id,
    );
    expect(thread.waitingForReply).toBe(false);
    expect(thread.unreadCount).toBeGreaterThanOrEqual(1);

    const staff2Overview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffA2Token));
    const staff2Thread = staff2Overview.body.data.threads.find(
      (t: { sessionId: string }) => t.sessionId === sessionA1Id,
    );
    expect(staff2Thread.unreadCount).toBe(2);

    // 店长已读清零；员工二仍未读 2
    const read = await request(app)
      .post("/api/v1/chat/guest/read")
      .set(auth(managerAToken))
      .send({ sessionId: sessionA1Id });
    expect(read.status).toBe(200);
    expect(read.body.data.unreadCount).toBe(0);
    const managerAfterRead = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(managerAToken));
    expect(
      managerAfterRead.body.data.threads.find(
        (t: { sessionId: string }) => t.sessionId === sessionA1Id,
      ).unreadCount,
    ).toBe(0);
    const staff2AfterRead = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffA2Token));
    expect(
      staff2AfterRead.body.data.threads.find(
        (t: { sessionId: string }) => t.sessionId === sessionA1Id,
      ).unreadCount,
    ).toBe(2);
  });

  it("跨店员工访问本店会话 403；分页 before/limit 正确", async () => {
    const crossList = await request(app)
      .get("/api/v1/chat/guest/messages")
      .set(auth(staffBToken))
      .query({ sessionId: sessionA1Id });
    expect(crossList.status).toBe(403);
    const crossRead = await request(app)
      .post("/api/v1/chat/guest/read")
      .set(auth(staffBToken))
      .send({ sessionId: sessionA1Id });
    expect(crossRead.status).toBe(403);
    const crossSend = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(staffBToken))
      .send({
        sessionId: sessionA1Id,
        kind: "TEXT",
        content: "越权",
        clientMsgId: "s:b-cross",
      });
    expect(crossSend.status).toBe(403);

    const latest = await request(app)
      .get("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .query({ sessionId: sessionA1Id, limit: 2 });
    expect(latest.status).toBe(200);
    expect(latest.body.data.messages).toHaveLength(2);
    expect(latest.body.data.hasMore).toBe(true);
    expect(latest.body.data.resetEpoch).toEqual(expect.any(Number));
    const earliestSeq = latest.body.data.messages[0].seq as number;

    // 新游标 beforeSeq：只取更早的一页，seq 严格更小
    const older = await request(app)
      .get("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .query({ sessionId: sessionA1Id, limit: 2, beforeSeq: earliestSeq });
    expect(older.status).toBe(200);
    expect(older.body.data.messages.length).toBeGreaterThanOrEqual(1);
    for (const message of older.body.data.messages as Array<{ seq: number }>) {
      expect(message.seq).toBeLessThan(earliestSeq);
    }

    // 旧 createdAt before 兼容
    const earliest = latest.body.data.messages[0].createdAt as string;
    const legacyOlder = await request(app)
      .get("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .query({ sessionId: sessionA1Id, limit: 2, before: earliest });
    expect(legacyOlder.status).toBe(200);
    expect(legacyOlder.body.data.messages.length).toBeGreaterThanOrEqual(1);
  });

  it("SETTLED 仍可聊；清台后双端关闭事件、只读保留、overview 移入已结束", async () => {
    // 结账（无未收款订单）→ SETTLED，仍可发
    const settle = await request(app)
      .post(`/api/v1/table-sessions/${sessionA1Id}/settle`)
      .set(auth(managerAToken));
    expect(settle.status).toBe(200);
    const settledSend = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "TEXT", content: "打包", clientMsgId: "c:settled-1" });
    expect(settledSend.status).toBe(201);

    const guestSocket = await connectSocket(guestA1Token);
    const staffSocket = await connectSocket(managerAToken);
    const guestClosedP = onceEvent<ConsumerChatClosedEventPayload>(
      guestSocket,
      SOCKET_EVENTS.CONSUMER_CHAT_CLOSED,
    );
    const staffClosedP = onceEvent<{
      storeId: string;
      sessionId: string;
      status: string;
      closedAt: string;
    }>(staffSocket, SOCKET_EVENTS.STORE_GUEST_CHAT_CLOSED);

    const close = await request(app)
      .post(`/api/v1/table-sessions/${sessionA1Id}/close`)
      .set(auth(managerAToken));
    expect(close.status).toBe(200);

    const guestClosed = await guestClosedP;
    expect(guestClosed).toMatchObject({
      storeId: storeAId,
      sessionId: sessionA1Id,
      status: "CLOSED",
    });
    const staffClosed = await staffClosedP;
    expect(staffClosed).toMatchObject({
      storeId: storeAId,
      sessionId: sessionA1Id,
      status: "CLOSED",
    });

    const state = await request(app)
      .get("/api/v1/consumer/chat")
      .set(auth(guestA1Token));
    expect(state.status).toBe(200);
    expect(state.body.data.canSend).toBe(false);
    expect(state.body.data.status).toBe("CLOSED");
    expect(state.body.data.closedAt).toBeTruthy();

    const guestList = await request(app)
      .get("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token));
    expect(guestList.status).toBe(409);
    expect(guestList.body.code).toBe(ERROR_CODES.GUEST_CHAT_SESSION_CLOSED);

    const guestSend = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "TEXT", content: "还能发吗", clientMsgId: "c:closed-new" });
    expect(guestSend.status).toBe(409);
    expect(guestSend.body.code).toBe(ERROR_CODES.GUEST_CHAT_SESSION_CLOSED);

    // 关闭后同 clientMsgId 重试仍幂等返回原消息
    const closedRetry = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token))
      .send({ kind: "TEXT", content: "打包", clientMsgId: "c:settled-1" });
    expect(closedRetry.status).toBe(201);
    expect(closedRetry.body.data.content).toBe("打包");

    // 员工只读保留
    const staffList = await request(app)
      .get("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .query({ sessionId: sessionA1Id });
    expect(staffList.status).toBe(200);
    expect(staffList.body.data.closed).toBe(true);
    expect(staffList.body.data.messages.length).toBeGreaterThan(0);

    const staffSend = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA1Id,
        kind: "TEXT",
        content: "太迟了",
        clientMsgId: "s:closed-new",
      });
    expect(staffSend.status).toBe(409);
    expect(staffSend.body.code).toBe(ERROR_CODES.GUEST_CHAT_SESSION_CLOSED);

    const overview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(managerAToken));
    const closedThread = overview.body.data.threads.find(
      (t: { sessionId: string }) => t.sessionId === sessionA1Id,
    );
    expect(closedThread).toMatchObject({
      sessionId: sessionA1Id,
      state: "CLOSED",
      waitingForReply: false,
      unreadCount: 0,
    });
    expect(closedThread.closedAt).toBeTruthy();
    expect(overview.body.data.totalUnread).toBe(1); // 仅统计接待中（A02 顾客消息 1 条未读）
    const activeThread = overview.body.data.threads.find(
      (t: { sessionId: string }) => t.sessionId === sessionA2Id,
    );
    expect(activeThread.state).toBe("ACTIVE");
  });

  it("04:00 sweep：只清已结束会话、活跃桌台豁免，resetEpoch 递增，关闭会话仍按关闭处理", async () => {
    const before = await guestChatStore.counts();
    const epochBefore = await guestChatStore.getResetEpoch();
    expect(before.messageCount).toBeGreaterThan(0);
    expect(before.mediaCount).toBeGreaterThan(0);

    const sweep = await runGuestChatSweep(new Date());
    expect(sweep.skipped).toBe(false);
    expect(sweep.removedSessionIds).toContain(sessionA1Id);
    expect(sweep.removedSessionIds).not.toContain(sessionA2Id);
    expect(sweep.resetEpoch).toBe(epochBefore + 1);

    // 活跃会话 A02 的消息与媒体保留，历史仍可读
    const a2Page = await request(app)
      .get("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token));
    expect(a2Page.status).toBe(200);
    expect(a2Page.body.data.messages.map((m: { content: string }) => m.content)).toContain("A02 的消息");
    expect(a2Page.body.data.resetEpoch).toBe(sweep.resetEpoch);

    // 被清会话 A01 的媒体不可读、线程从 overview 移除
    const mediaGone = await request(app)
      .get(`/api/v1/chat/guest/media/${guestMediaId}`)
      .set(auth(managerAToken));
    expect(mediaGone.status).toBe(404);

    const overviewAfter = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(managerAToken));
    expect(
      overviewAfter.body.data.threads.some(
        (t: { sessionId: string }) => t.sessionId === sessionA1Id,
      ),
    ).toBe(false);
    expect(
      overviewAfter.body.data.threads.some(
        (t: { sessionId: string }) => t.sessionId === sessionA2Id,
      ),
    ).toBe(true);

    // 活跃会话可继续发送
    const afterReset = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token))
      .send({ kind: "TEXT", content: "新的一天", clientMsgId: "c:a2-new-day" });
    expect(afterReset.status).toBe(201);

    // 已关闭会话仍按关闭态处理
    const closedAfterReset = await request(app)
      .get("/api/v1/consumer/chat/messages")
      .set(auth(guestA1Token));
    expect(closedAfterReset.status).toBe(409);
    expect(closedAfterReset.body.code).toBe(ERROR_CODES.GUEST_CHAT_SESSION_CLOSED);
  });

  it("媒体配额原子预占/回滚、PENDING 30 分钟回收、会话消息日配额", async () => {
    const fakeSessionId = randomUUID();
    const dayKey = "2099-01-01";
    const limits = { sessionCount: 1, sessionBytes: 10_000, storeCount: 2, storeBytes: 20_000 };
    const first = await guestChatStore.reserveMediaQuota(fakeSessionId, storeAId, dayKey, 400, limits);
    expect(first.status).toBe("OK");
    const second = await guestChatStore.reserveMediaQuota(fakeSessionId, storeAId, dayKey, 400, limits);
    expect(second.status).toBe("SESSION_COUNT");
    await guestChatStore.releaseMediaQuota(fakeSessionId, storeAId, dayKey, 400);
    const reReserved = await guestChatStore.reserveMediaQuota(
      fakeSessionId,
      storeAId,
      dayKey,
      400,
      limits,
    );
    expect(reReserved.status).toBe("OK");
    const overBytes = await guestChatStore.reserveMediaQuota(
      fakeSessionId,
      storeAId,
      dayKey,
      9_800,
      { ...limits, sessionCount: 5 },
    );
    expect(overBytes.status).toBe("SESSION_BYTES");

    // 会话消息日配额：Lua 原子校验，超限返回 QUOTA
    const draft = {
      id: randomUUID(),
      storeId: storeAId,
      sessionId: fakeSessionId,
      senderType: "GUEST" as const,
      senderEmployeeId: null,
      senderName: null,
      senderRoles: [],
      kind: "TEXT" as const,
      content: "配额",
      mediaId: null,
      media: null,
      replyToMessageId: null,
      replyTo: null,
      clientMsgId: "quota-1",
      createdAt: new Date().toISOString(),
    };
    expect((await guestChatStore.appendMessage(draft, { sessionMsgDailyLimit: 1, dayKey })).status).toBe("OK");
    const over = await guestChatStore.appendMessage(
      { ...draft, id: randomUUID(), clientMsgId: "quota-2" },
      { sessionMsgDailyLimit: 1, dayKey },
    );
    expect(over.status).toBe("QUOTA");
    await guestChatStore.deleteSession(fakeSessionId);

    // 活跃会话 A02 上传图片但不发送 → 超过 30 分钟后回收对象与元数据
    const upload = await request(app)
      .post("/api/v1/consumer/chat/media")
      .set(auth(guestA2Token))
      .field("sessionId", sessionA2Id)
      .attach("file", fakeJpeg(300, 800, 600), { filename: "pending.jpg", contentType: "image/jpeg" });
    expect(upload.status).toBe(201);
    const pendingMediaId = upload.body.data.mediaId as string;
    const readable = await request(app)
      .get(`/api/v1/consumer/chat/media/${pendingMediaId}`)
      .set(auth(guestA2Token));
    expect(readable.status).toBe(200);

    const reclaimed = await runGuestChatPendingMediaReclaim(new Date(Date.now() + 60 * 60 * 1000));
    expect(reclaimed.reclaimedCount).toBeGreaterThanOrEqual(1);
    const gone = await request(app)
      .get(`/api/v1/consumer/chat/media/${pendingMediaId}`)
      .set(auth(guestA2Token));
    expect(gone.status).toBe(404);
  });

  it("磁盘水位低于阈值：上传直接 429，且恢复后仍可正常上传（无残留预占）", async () => {
    const original = getGuestChatMediaStorage();
    __setGuestChatMediaStorageForTest({
      putObject: (key, buffer, type) => original.putObject(key, buffer, type),
      getObject: (key) => original.getObject(key),
      deleteObjects: (keys) => original.deleteObjects(keys),
      freeSpaceRatio: async () => 0.01,
    });
    try {
      const rejected = await request(app)
        .post("/api/v1/consumer/chat/media")
        .set(auth(guestA2Token))
        .field("sessionId", sessionA2Id)
        .attach("file", fakeJpeg(200, 400, 300), {
          filename: "disk-full.jpg",
          contentType: "image/jpeg",
        });
      expect(rejected.status).toBe(429);
      expect(rejected.body.message).toContain("存储空间不足");
    } finally {
      __setGuestChatMediaStorageForTest(original);
    }

    // 水位恢复后同一会话还能上传：说明熔断发生在预占配额之前，没有把额度占死
    const ok = await request(app)
      .post("/api/v1/consumer/chat/media")
      .set(auth(guestA2Token))
      .field("sessionId", sessionA2Id)
      .attach("file", fakeJpeg(201, 400, 300), {
        filename: "disk-ok.jpg",
        contentType: "image/jpeg",
      });
    expect(ok.status).toBe(201);
  });
  it("每日 sweep 调度按 Asia/Shanghai 04:00 计算，cron 可配置", () => {
    const schedule = parseGuestChatResetSchedule("0 4 * * *");
    // 03:30 -> 04:00 还有 30 分钟（UTC 19:30 对应东八区次日 03:30）
    expect(
      msUntilNextShanghaiReset(new Date("2026-12-22T19:30:00.000Z"), schedule),
    ).toBe(30 * 60 * 1000);
    // 04:00 整点触发后下一次是 24 小时后
    expect(
      msUntilNextShanghaiReset(new Date("2026-12-22T20:00:00.000Z"), schedule),
    ).toBe(24 * 60 * 60 * 1000);
    expect(parseGuestChatResetSchedule("30 3 * * *")).toEqual({ hour: 3, minute: 30 });
    expect(parseGuestChatResetSchedule("bad-cron")).toEqual({ hour: 4, minute: 0 });
  });

  it("推送收件人过滤：非总部在职、当班、非 REST_FULL；无排班门店纳入全部在职", async () => {
    const { rows } = await pool.query<{ id: string; name: string }>(
      "SELECT id, name FROM employees WHERE name IN ($1, $2, $3)",
      ["顾客接待店长", "顾客接待员工二", "B店员工"],
    );
    const idByName = new Map(rows.map((row) => [row.name, row.id]));
    const managerId = idByName.get("顾客接待店长")!;
    const staff2Id = idByName.get("顾客接待员工二")!;
    const staffBId = idByName.get("B店员工")!;
    const superRow = await pool.query<{ id: string }>(
      "SELECT id FROM employees WHERE 'SUPER_ADMIN' = ANY(roles) LIMIT 1",
    );
    const superId = superRow.rows[0]!.id;

    await pool.query(
      `INSERT INTO device_tokens (employee_id, token, platform)
       VALUES ($1, 'ExponentPushToken[push-manager-a]', 'ios'),
              ($2, 'ExponentPushToken[push-staff-a2]', 'android'),
              ($3, 'ExponentPushToken[push-staff-b]', 'ios'),
              ($4, 'ExponentPushToken[push-super]', 'ios')
       ON CONFLICT (token) DO UPDATE SET employee_id = EXCLUDED.employee_id`,
      [managerId, staff2Id, staffBId, superId],
    );
    await pool.query(
      `INSERT INTO employee_schedules (store_id, employee_id, work_date, shift_code, start_time, end_time)
       VALUES ($1, $2, '2026-12-22', 'FULL', '09:00', '18:00'),
              ($1, $3, '2026-12-22', 'REST_FULL', NULL, NULL)
       ON CONFLICT (employee_id, work_date) DO UPDATE
         SET store_id = EXCLUDED.store_id, shift_code = EXCLUDED.shift_code,
             start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time`,
      [storeAId, managerId, staff2Id],
    );

    // 上海时间 10:00：店长当班；员工二 REST_FULL；超级管理员是总部职能域；B店员工不在本店
    const now = new Date("2026-12-22T02:00:00.000Z");
    const recipientsA = await resolveGuestChatPushRecipients(storeAId, now);
    expect(recipientsA.map((r) => r.tokens)).toEqual([["ExponentPushToken[push-manager-a]"]]);

    // 上海时间 11:30（UTC 03:30）仍当班；19:00（UTC 11:00）下班后为空
    expect(await resolveGuestChatPushRecipients(storeAId, new Date("2026-12-22T03:30:00.000Z"))).toHaveLength(1);
    expect(await resolveGuestChatPushRecipients(storeAId, new Date("2026-12-22T11:00:00.000Z"))).toEqual([]);

    // B 店没有任何排班数据：纳入全部在职非总部员工
    const recipientsB = await resolveGuestChatPushRecipients(storeBId, now);
    expect(recipientsB.map((r) => r.tokens)).toEqual([["ExponentPushToken[push-staff-b]"]]);
  });

  it("推送任务：10s 合并、15s 节流、2 分钟升级一次、新消息重置、员工回复取消、推送关闭降级", async () => {
    const now = new Date("2026-12-22T02:00:00.000Z");
    const redis = await getGuestChatRedis(1000);
    await redis.del(`gc:push:throttle:${sessionA2Id}`, `gc:push:escalate:${sessionA2Id}`);

    const guestSend = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token))
      .send({ kind: "TEXT", content: "请来一下", clientMsgId: "c:push-1" });
    expect(guestSend.status).toBe(201);
    const seq1 = guestSend.body.data.seq as number;

    const captured: PushMessage[][] = [];
    const mockSend = async (messages: readonly PushMessage[]) => {
      captured.push([...messages]);
      return { sent: messages.length, invalidTokens: [] };
    };

    const first = await runGuestChatPushJob(
      { sessionId: sessionA2Id, storeId: storeAId, kind: "INITIAL", seq: seq1 },
      { now, sendPush: mockSend },
    );
    expect(first.status).toBe("SENT");
    expect(first.recipientCount).toBe(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toHaveLength(1);
    const message = captured[0]![0]!;
    expect(message.to).toBe("ExponentPushToken[push-manager-a]");
    expect(message.title).toBe("A02 桌顾客消息");
    expect(message.body).toBe("请来一下");
    expect(message.channelId).toBe("guest_chat");
    expect(message.sound).toBe("guest_chat_alert.wav");
    expect(message.priority).toBe("high");
    expect(message.data).toMatchObject({
      type: "GUEST_CHAT_WAITING",
      route: `/guest-chat/${sessionA2Id}`,
      sessionId: sessionA2Id,
      storeId: storeAId,
      kind: "INITIAL",
    });
    expect(message.data?.unreadCount as number).toBeGreaterThanOrEqual(1);

    // 15 秒内重复触发被节流，不重复推送，返回剩余等待时间供队列重排
    const throttled = await runGuestChatPushJob(
      { sessionId: sessionA2Id, storeId: storeAId, kind: "INITIAL", seq: seq1 },
      { now, sendPush: mockSend },
    );
    expect(throttled.status).toBe("THROTTLED");
    expect(throttled.retryAfterMs).toBeGreaterThan(0);
    expect(captured).toHaveLength(1);

    // 2 分钟升级提醒：同一等待周期只发一次
    const escalate = await runGuestChatPushJob(
      { sessionId: sessionA2Id, storeId: storeAId, kind: "ESCALATE", seq: seq1 },
      { now: new Date(now.getTime() + 120_000), sendPush: mockSend },
    );
    expect(escalate.status).toBe("SENT");
    expect(captured).toHaveLength(2);
    expect(captured[1]![0]!.body).toBe("已等待 2 分钟，请尽快回复");
    const escalateAgain = await runGuestChatPushJob(
      { sessionId: sessionA2Id, storeId: storeAId, kind: "ESCALATE", seq: seq1 },
      { now: new Date(now.getTime() + 130_000), sendPush: mockSend },
    );
    expect(escalateAgain.status).toBe("SKIPPED");
    expect(captured).toHaveLength(2);

    // 顾客再发新消息：旧等待周期的升级任务作废；重置后新周期可再次升级
    const guestSend2 = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token))
      .send({ kind: "TEXT", content: "还在吗", clientMsgId: "c:push-2" });
    expect(guestSend2.status).toBe(201);
    const seq2 = guestSend2.body.data.seq as number;
    expect(seq2).toBeGreaterThan(seq1);
    const staleEscalate = await runGuestChatPushJob(
      { sessionId: sessionA2Id, storeId: storeAId, kind: "ESCALATE", seq: seq1 },
      { now: new Date(now.getTime() + 150_000), sendPush: mockSend },
    );
    expect(staleEscalate.status).toBe("SKIPPED");
    await resetGuestChatPushState(sessionA2Id);
    const newEscalate = await runGuestChatPushJob(
      { sessionId: sessionA2Id, storeId: storeAId, kind: "ESCALATE", seq: seq2 },
      { now: new Date(now.getTime() + 150_000), sendPush: mockSend },
    );
    expect(newEscalate.status).toBe("SENT");
    expect(captured).toHaveLength(3);

    // 推送关闭降级：测试环境 EXPO_PUSH_ENABLED=false，不真正发送，返回 DISABLED
    await redis.del(`gc:push:throttle:${sessionA2Id}`);
    const guestSend3 = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token))
      .send({ kind: "TEXT", content: "有推送吗", clientMsgId: "c:push-3" });
    expect(guestSend3.status).toBe(201);
    const disabled = await runGuestChatPushJob(
      {
        sessionId: sessionA2Id,
        storeId: storeAId,
        kind: "INITIAL",
        seq: guestSend3.body.data.seq as number,
      },
      { now },
    );
    expect(disabled.status).toBe("DISABLED");

    // 员工回复后：待执行推送任务直接跳过（不向员工推送自己的回复）
    const reply = await request(app)
      .post("/api/v1/chat/guest/messages")
      .set(auth(managerAToken))
      .send({
        sessionId: sessionA2Id,
        kind: "TEXT",
        content: "马上来",
        clientMsgId: "s:push-reply-1",
      });
    expect(reply.status).toBe(201);
    const afterReply = await runGuestChatPushJob(
      {
        sessionId: sessionA2Id,
        storeId: storeAId,
        kind: "ESCALATE",
        seq: guestSend3.body.data.seq as number,
      },
      { now, sendPush: mockSend },
    );
    expect(afterReply.status).toBe("SKIPPED");
    expect(captured).toHaveLength(3);

    // 失效 token 由推送结果清理
    const guestSend4 = await request(app)
      .post("/api/v1/consumer/chat/messages")
      .set(auth(guestA2Token))
      .send({ kind: "TEXT", content: "最后一条", clientMsgId: "c:push-4" });
    expect(guestSend4.status).toBe(201);
    await redis.del(`gc:push:throttle:${sessionA2Id}`);
    const invalid = await runGuestChatPushJob(
      {
        sessionId: sessionA2Id,
        storeId: storeAId,
        kind: "INITIAL",
        seq: guestSend4.body.data.seq as number,
      },
      {
        now,
        sendPush: async (messages) => ({
          sent: messages.length,
          invalidTokens: ["ExponentPushToken[push-manager-a]"],
        }),
      },
    );
    expect(invalid.status).toBe("SENT");
    const tokensLeft = await pool.query(
      "SELECT 1 FROM device_tokens WHERE token = 'ExponentPushToken[push-manager-a]'",
    );
    expect(tokensLeft.rowCount).toBe(0);
  });
});

// 保证未使用的响应类型引用不触发 lint（仅类型辅助）
export type _GuestChatApiResponse = ApiResponse<GuestChatState>;