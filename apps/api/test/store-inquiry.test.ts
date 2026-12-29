/**
 * 集成测试：顾客端「联系门店」售前咨询（多门店隔离 / 权限 / 只读 / TTL）。
 * 覆盖：
 * - 咨询开关默认关闭、店长无权修改品牌字段、总部可开启；
 * - 公开门店列表包含「仅咨询」门店、隐藏两者皆关门店；
 * - 免登录建线程、线程令牌隔离、他店员工 404、员工总览/未读/待回复/已读/回复/幂等；
 * - 总览与每日 sweep 只读不续期（避免 30 天 TTL 被轮询/清理无限延长）；
 * - 门店关闭咨询开关后员工与顾客均不可继续发送，已有记录只读可查，重新开启恢复。
 */
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  ROLE_CODES,
  SOCKET_EVENTS,
  type ConsumerStorePublic,
  type GuestChatMessagesPage,
  type GuestChatState,
  type StoreInquiryThreadResult,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";
import { closeRedis, getGuestChatRedis } from "../src/infra/cache/redis.client.js";
import {
  resetStoreInquiryPushState,
  runGuestChatPushJob,
  runGuestChatSweep,
} from "../src/modules/guest-chat/guest-chat.index.js";
import { guestChatStore } from "../src/modules/guest-chat/guest-chat.store.js";
import type { PushMessage } from "../src/modules/notification/notification.push.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let staffAToken = "";
let staffBToken = "";
let threadAId = "";
let threadAToken = "";
let threadGuestLabel = "";
let threadSeq = 0;
let guestMsgId = "";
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
  const phone = `136${String(Date.now()).slice(-6)}${String(seq % 100).padStart(2, "0")}`;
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

async function setInquiry(storeId: string, inquiryEnabled: boolean): Promise<void> {
  const res = await request(app)
    .patch(`/api/v1/store/stores/${storeId}/consumer-settings`)
    .set(auth(superToken))
    .send({ inquiryEnabled });
  expect(res.status).toBe(200);
  expect(res.body.data.inquiryEnabled).toBe(inquiryEnabled);
}

async function publicStores(): Promise<ConsumerStorePublic[]> {
  const res = await request(app).get("/api/v1/consumer/stores");
  expect(res.status).toBe(200);
  return res.body.data as ConsumerStorePublic[];
}

function fakePng(size = 300, width = 640, height = 480): Buffer {
  const buffer = Buffer.alloc(Math.max(size, 33), 0x51);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

beforeAll(async () => {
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

  storeAId = await newStore("INQ_A", "联系门店测试A店");
  storeBId = await newStore("INQ_B", "联系门店测试B店");
  staffAToken = await activeEmployee("A店顾问", ROLE_CODES.STAFF, storeAId);
  staffBToken = await activeEmployee("B店员工", ROLE_CODES.STAFF, storeBId);

  httpServer = createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  initSocket(httpServer);
});

afterAll(async () => {
  await closeSocket();
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  await closeRedis();
  await pool.end();
});

describe("门店咨询（联系门店）", () => {
  it("默认关闭且店长不可改，总部可开启；公开门店列表按 点单||咨询 过滤", async () => {
    const defaults = await request(app)
      .get(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(staffAToken));
    expect(defaults.status).toBe(200);
    expect(defaults.body.data.inquiryEnabled).toBe(false);

    const managerDenied = await request(app)
      .patch(`/api/v1/store/stores/${storeAId}/consumer-settings`)
      .set(auth(staffAToken))
      .send({ inquiryEnabled: true });
    expect(managerDenied.status).toBe(403);
    expect((await publicStores()).map((s) => s.id)).toEqual([]);

    await setInquiry(storeAId, true);
    // 仅开启了咨询、未开启扫码点单的门店也必须出现在公开门店列表里
    let stores = await publicStores();
    expect(stores.map((s) => s.id)).toEqual([storeAId]);
    expect(stores[0]).toMatchObject({ orderingEnabled: false, inquiryEnabled: true });

    const noInquiry = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .send({ storeId: storeBId });
    expect(noInquiry.status).toBe(409);
    expect(noInquiry.body.code).toBe(ERROR_CODES.STORE_INQUIRY_DISABLED);

    // 只开点单未开咨询的门店也可公开，但不允许发起咨询
    const orderingOnly = await request(app)
      .patch(`/api/v1/store/stores/${storeBId}/consumer-settings`)
      .set(auth(superToken))
      .send({ orderingEnabled: true });
    expect(orderingOnly.status).toBe(200);
    stores = await publicStores();
    expect(stores.map((s) => s.id).sort()).toEqual([storeAId, storeBId].sort());
  });

  it("免登录创建独立线程；每次新建线程互不串用，状态与消息可读写", async () => {
    const create = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .send({ storeId: storeAId, channel: "H5" });
    expect(create.status).toBe(201);
    const created = create.body.data as StoreInquiryThreadResult;
    expect(created.storeId).toBe(storeAId);
    expect(created.guestLabel).toMatch(/^访客 /);
    expect(created.token.length).toBeGreaterThan(20);
    threadAId = created.threadId;
    threadAToken = created.token;
    threadGuestLabel = created.guestLabel;

    const first = await request(app)
      .get("/api/v1/consumer/store-chat")
      .set(auth(threadAToken));
    expect(first.status).toBe(200);
    expect(first.body.data as GuestChatState).toMatchObject({
      enabled: true,
      storeName: "联系门店测试A店",
      sessionId: threadAId,
      status: "OPEN",
      canSend: true,
    });

    const second = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .send({ storeId: storeAId });
    expect(second.status).toBe(201);
    expect(second.body.data.threadId).not.toBe(threadAId);

    // 线程 2 看不到线程 1 的历史
    const secondMessages = await request(app)
      .get("/api/v1/consumer/store-chat/messages")
      .set(auth(second.body.data.token as string));
    expect(secondMessages.status).toBe(200);
    expect(secondMessages.body.data.messages).toEqual([]);
  });

  it("顾客发消息幂等；员工总览/未读/待回复、已读、回复与幂等正确；跨店员工 404", async () => {
    const send = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken))
      .send({ kind: "TEXT", content: "想订周六晚上的包间", clientMsgId: "inq:g:1" });
    expect(send.status).toBe(201);
    guestMsgId = send.body.data.id;
    threadSeq = send.body.data.seq as number;
    const dup = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken))
      .send({ kind: "TEXT", content: "想订周六晚上的包间", clientMsgId: "inq:g:1" });
    expect(dup.status).toBe(201);
    expect(dup.body.data.id).toBe(guestMsgId);

    const overviewA = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffAToken));
    expect(overviewA.status).toBe(200);
    expect(overviewA.body.data).toMatchObject({ totalUnread: 0, waitingCount: 0, inquiryUnread: 1, inquiryWaitingCount: 1 });
    expect(overviewA.body.data.inquiryThreads).toHaveLength(1);
    expect(overviewA.body.data.inquiryThreads[0]).toMatchObject({
      threadId: threadAId,
      state: "ACTIVE",
      unreadCount: 1,
      waitingForReply: true,
    });

    // 他店员工：总览看不到、读消息/回复/已读均 404
    const overviewB = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffBToken));
    expect(overviewB.body.data.inquiryThreads).toEqual([]);
    const crossRead = await request(app)
      .get(`/api/v1/chat/guest/inquiry/messages?threadId=${threadAId}`)
      .set(auth(staffBToken));
    expect(crossRead.status).toBe(404);
    const crossReply = await request(app)
      .post("/api/v1/chat/guest/inquiry/messages")
      .set(auth(staffBToken))
      .send({ threadId: threadAId, kind: "TEXT", content: "越权回复", clientMsgId: "inq:b:1" });
    expect(crossReply.status).toBe(404);
    const crossReadMark = await request(app)
      .post("/api/v1/chat/guest/inquiry/read")
      .set(auth(staffBToken))
      .send({ threadId: threadAId });
    expect(crossReadMark.status).toBe(404);

    const pageA = await request(app)
      .get(`/api/v1/chat/guest/inquiry/messages?threadId=${threadAId}`)
      .set(auth(staffAToken));
    expect(pageA.status).toBe(200);
    expect(pageA.body.data).toMatchObject({ closed: false, state: "ACTIVE" });
    expect(pageA.body.data.messages).toHaveLength(1);

    const read = await request(app)
      .post("/api/v1/chat/guest/inquiry/read")
      .set(auth(staffAToken))
      .send({ threadId: threadAId });
    expect(read.status).toBe(200);
    const overviewRead = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffAToken));
    expect(overviewRead.body.data.inquiryUnread).toBe(0);
    expect(overviewRead.body.data.inquiryWaitingCount).toBe(1);

    const reply = await request(app)
      .post("/api/v1/chat/guest/inquiry/messages")
      .set(auth(staffAToken))
      .send({
        threadId: threadAId,
        kind: "TEXT",
        content: "可以的，周六晚上 7 点有包间",
        clientMsgId: "inq:s:1",
        replyToMessageId: guestMsgId,
      });
    expect(reply.status).toBe(201);
    expect(reply.body.data.replyTo).toMatchObject({ id: guestMsgId });
    const replyDup = await request(app)
      .post("/api/v1/chat/guest/inquiry/messages")
      .set(auth(staffAToken))
      .send({
        threadId: threadAId,
        kind: "TEXT",
        content: "可以的，周六晚上 7 点有包间",
        clientMsgId: "inq:s:1",
        replyToMessageId: guestMsgId,
      });
    expect(replyDup.status).toBe(201);
    expect(replyDup.body.data.id).toBe(reply.body.data.id);

    const overviewReplied = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffAToken));
    expect(overviewReplied.body.data.inquiryWaitingCount).toBe(0);

    const guestPage = await request(app)
      .get("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken));
    expect(guestPage.status).toBe(200);
    expect((guestPage.body.data as GuestChatMessagesPage).messages).toHaveLength(2);
  });

  it("咨询访客令牌连 Socket：握手成功收到 READY，实时收到本线程员工回复，串不到其他线程", async () => {
    const port = (httpServer.address() as AddressInfo).port;
    const open = (token: string) =>
      new Promise<{ socket: ClientSocket; ready: Record<string, unknown> }>((resolve, reject) => {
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
        socket.once(SOCKET_EVENTS.READY, (ready: Record<string, unknown>) => {
          clearTimeout(timer);
          resolve({ socket, ready });
        });
        socket.once("connect_error", (err) => {
          clearTimeout(timer);
          socket.disconnect();
          reject(err);
        });
      });

    // 另建一条线程：验证消息不会广播到别的咨询线程
    const other = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .send({ storeId: storeAId });
    expect(other.status).toBe(201);
    const otherToken = other.body.data.token as string;

    const guest = await open(threadAToken);
    const stranger = await open(otherToken);
    try {
      // 咨询访客连接：只拿 READY（带 inquiry 标记），不走员工身份路径（此前会因 identity 为空把进程带崩）
      expect(guest.ready).toMatchObject({
        inquiry: true,
        storeId: storeAId,
        threadId: threadAId,
      });
      expect(stranger.ready).toMatchObject({ inquiry: true, threadId: other.body.data.threadId });

      const strangerGot: string[] = [];
      stranger.socket.on(SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE, (payload: unknown) => {
        strangerGot.push(JSON.stringify(payload));
      });
      const guestGot = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting inquiry message")), 3000);
        guest.socket.once(SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE, (payload: unknown) => {
          clearTimeout(timer);
          resolve(JSON.stringify(payload));
        });
      });

      const reply = await request(app)
        .post("/api/v1/chat/guest/inquiry/messages")
        .set(auth(staffAToken))
        .send({
          threadId: threadAId,
          kind: "TEXT",
          content: "实时推送：周六晚 7 点包间已留好",
          clientMsgId: "inq:s:socket-1",
        });
      expect(reply.status).toBe(201);

      const received = await guestGot;
      expect(received).toContain("实时推送：周六晚 7 点包间已留好");
      expect(received).toContain(threadAId);
      await new Promise((r) => setTimeout(r, 400));
      expect(strangerGot).toEqual([]);

      // 员工连接不受影响：仍拿到员工自己的 READY（storeIds 数据范围）
      const staff = await open(staffAToken);
      expect(Array.isArray(staff.ready.storeIds)).toBe(true);
      expect(staff.ready.storeIds).toContain(storeAId);
      staff.socket.disconnect();
    } finally {
      guest.socket.disconnect();
      stranger.socket.disconnect();
    }
  });

  it("咨询图片上传与读取：顾客/员工各传各读，他店员工不可读取本店图片", async () => {
    const guestUpload = await request(app)
      .post("/api/v1/consumer/store-chat/media")
      .set(auth(threadAToken))
      .attach("file", fakePng(), { filename: "menu.png", contentType: "image/png" });
    expect(guestUpload.status).toBe(201);
    const guestMediaId = guestUpload.body.data.mediaId as string;
    const guestImage = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken))
      .send({ kind: "IMAGE", mediaId: guestMediaId, clientMsgId: "inq:g:img1" });
    expect(guestImage.status).toBe(201);
    expect(guestImage.body.data.kind).toBe("IMAGE");

    const staffUpload = await request(app)
      .post("/api/v1/chat/guest/inquiry/media")
      .set(auth(staffAToken))
      .field("sessionId", threadAId)
      .attach("file", fakePng(), { filename: "table.png", contentType: "image/png" });
    expect(staffUpload.status).toBe(201);
    const staffMediaId = staffUpload.body.data.mediaId as string;
    const staffImage = await request(app)
      .post("/api/v1/chat/guest/inquiry/messages")
      .set(auth(staffAToken))
      .send({ threadId: threadAId, kind: "IMAGE", mediaId: staffMediaId, clientMsgId: "inq:s:img1" });
    expect(staffImage.status).toBe(201);
    expect(staffImage.body.data.kind).toBe("IMAGE");

    const ownRead = await request(app)
      .get(`/api/v1/chat/guest/inquiry/media/${staffMediaId}`)
      .set(auth(staffAToken));
    expect(ownRead.status).toBe(200);
    expect(ownRead.headers["content-type"]).toContain("image/png");

    const crossStoreRead = await request(app)
      .get(`/api/v1/chat/guest/inquiry/media/${staffMediaId}`)
      .set(auth(staffBToken));
    expect(crossStoreRead.status).toBe(404);
  });

  it("顾客咨询推送：只推本店有设备员工，带咨询标题与独立深链；10s 合并/15s 节流、2 分钟升级、员工回复后跳过", async () => {
    for (const [token, staffToken] of [
      ["ExponentPushToken[push-inquiry-a]", staffAToken],
      ["ExponentPushToken[push-inquiry-b]", staffBToken],
    ] as const) {
      const reg = await request(app)
        .post("/api/v1/notifications/device-tokens")
        .set(auth(staffToken))
        .send({ token, platform: "ios" });
      expect(reg.status).toBe(200);
    }

    const send = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken))
      .send({ kind: "TEXT", content: "包间可以坐 8 个人吗", clientMsgId: "inq:g:push1" });
    expect(send.status).toBe(201);
    threadSeq = send.body.data.seq as number;

    const captured: PushMessage[][] = [];
    const mockSend = async (messages: readonly PushMessage[]) => {
      captured.push([...messages]);
      return { sent: messages.length, invalidTokens: [] };
    };
    const now = new Date();

    const first = await runGuestChatPushJob(
      { sessionId: threadAId, storeId: storeAId, kind: "INITIAL", seq: threadSeq, channel: "STORE" },
      { now, sendPush: mockSend },
    );
    expect(first).toMatchObject({ status: "SENT", recipientCount: 1 });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toHaveLength(1);
    const message = captured[0]![0]!;
    expect(message.to).toBe("ExponentPushToken[push-inquiry-a]");
    expect(message.title).toBe(`门店咨询 · ${threadGuestLabel}`);
    expect(message.body).toBe("包间可以坐 8 个人吗");
    expect(message.channelId).toBe("guest_chat");
    expect(message.sound).toBe("guest_chat_alert.wav");
    expect(message.priority).toBe("high");
    expect(message.data).toMatchObject({
      type: "GUEST_CHAT_WAITING",
      channel: "INQUIRY",
      route: `/guest-chat-inquiry/${threadAId}`,
      sessionId: threadAId,
      threadId: threadAId,
      storeId: storeAId,
      tableName: threadGuestLabel,
      kind: "INITIAL",
    });

    const throttled = await runGuestChatPushJob(
      { sessionId: threadAId, storeId: storeAId, kind: "INITIAL", seq: threadSeq, channel: "STORE" },
      { now, sendPush: mockSend },
    );
    expect(throttled.status).toBe("THROTTLED");
    expect(captured).toHaveLength(1);

    const escalate = await runGuestChatPushJob(
      {
        sessionId: threadAId,
        storeId: storeAId,
        kind: "ESCALATE",
        seq: threadSeq,
        channel: "STORE",
      },
      { now: new Date(now.getTime() + 120_000), sendPush: mockSend },
    );
    expect(escalate.status).toBe("SENT");
    expect(captured).toHaveLength(2);
    expect(captured[1]![0]!.body).toBe("已等待 2 分钟，请尽快回复");
    const escalateAgain = await runGuestChatPushJob(
      {
        sessionId: threadAId,
        storeId: storeAId,
        kind: "ESCALATE",
        seq: threadSeq,
        channel: "STORE",
      },
      { now: new Date(now.getTime() + 130_000), sendPush: mockSend },
    );
    expect(escalateAgain.status).toBe("SKIPPED");

    // 员工回复后待执行升级任务自动跳过，并清掉升级去重键允许下一轮
    const reply = await request(app)
      .post("/api/v1/chat/guest/inquiry/messages")
      .set(auth(staffAToken))
      .send({
        threadId: threadAId,
        kind: "TEXT",
        content: "可以的，8 人包间有的",
        clientMsgId: "inq:s:push-reply",
      });
    expect(reply.status).toBe(201);
    await resetStoreInquiryPushState(threadAId);
    const afterReply = await runGuestChatPushJob(
      {
        sessionId: threadAId,
        storeId: storeAId,
        kind: "ESCALATE",
        seq: threadSeq,
        channel: "STORE",
      },
      { now, sendPush: mockSend },
    );
    expect(afterReply.status).toBe("SKIPPED");
    expect(captured).toHaveLength(2);
  });

  it("员工总览与 sweep 只读不续期：咨询线程 30 天 TTL 不会被巡检无限延长", async () => {
    const redis = await getGuestChatRedis();
    const metaKey = `gc:session:${threadAId}:meta`;
    await redis.expire(metaKey, 120);
    const before = await redis.ttl(metaKey);
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThanOrEqual(120);

    const overview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffAToken));
    expect(overview.status).toBe(200);
    const afterOverview = await redis.ttl(metaKey);
    expect(afterOverview).toBeGreaterThan(0);
    expect(afterOverview).toBeLessThanOrEqual(120);

    const swept = await runGuestChatSweep(new Date());
    expect(swept.removedSessionIds).not.toContain(threadAId);
    const afterSweep = await redis.ttl(metaKey);
    expect(afterSweep).toBeGreaterThan(0);
    expect(afterSweep).toBeLessThanOrEqual(120);
  });

  it("关闭咨询开关：顾客与员工均只读不可发，总览不计未读/待回复；重新开启恢复", async () => {
    await setInquiry(storeAId, false);

    const state = await request(app)
      .get("/api/v1/consumer/store-chat")
      .set(auth(threadAToken));
    expect(state.status).toBe(200);
    expect(state.body.data).toMatchObject({ enabled: false, status: "CLOSED", canSend: false });

    const guestSend = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken))
      .send({ kind: "TEXT", content: "还能发吗", clientMsgId: "inq:g:disabled" });
    expect(guestSend.status).toBe(409);
    expect(guestSend.body.code).toBe(ERROR_CODES.STORE_INQUIRY_DISABLED);

    const guestRead = await request(app)
      .get("/api/v1/consumer/store-chat/messages")
      .set(auth(threadAToken));
    expect(guestRead.status).toBe(200);
    expect(guestRead.body.data.messages.length).toBeGreaterThanOrEqual(2);

    const overview = await request(app)
      .get("/api/v1/chat/guest/overview")
      .set(auth(staffAToken));
    expect(overview.body.data.inquiryThreads[0]).toMatchObject({ threadId: threadAId, state: "CLOSED", unreadCount: 0, waitingForReply: false });
    expect(overview.body.data.inquiryUnread).toBe(0);
    expect(overview.body.data.inquiryWaitingCount).toBe(0);

    const staffPage = await request(app)
      .get(`/api/v1/chat/guest/inquiry/messages?threadId=${threadAId}`)
      .set(auth(staffAToken));
    expect(staffPage.status).toBe(200);
    expect(staffPage.body.data).toMatchObject({ closed: true, state: "CLOSED" });
    expect(staffPage.body.data.messages.length).toBeGreaterThanOrEqual(2);

    const staffSend = await request(app)
      .post("/api/v1/chat/guest/inquiry/messages")
      .set(auth(staffAToken))
      .send({ threadId: threadAId, kind: "TEXT", content: "关闭后不应发出", clientMsgId: "inq:s:disabled" });
    expect(staffSend.status).toBe(409);
    expect(staffSend.body.code).toBe(ERROR_CODES.STORE_INQUIRY_DISABLED);

    const storesWhenOff = await publicStores();
    expect(storesWhenOff.map((s) => s.id)).toEqual([storeBId]);

    // 重新开启后已有线程恢复可发（meta 未永久关闭）
    await setInquiry(storeAId, true);
    const stateOn = await request(app)
      .get("/api/v1/consumer/store-chat")
      .set(auth(threadAToken));
    expect(stateOn.body.data).toMatchObject({ enabled: true, status: "OPEN", canSend: true });
    const staffPageOn = await request(app)
      .get(`/api/v1/chat/guest/inquiry/messages?threadId=${threadAId}`)
      .set(auth(staffAToken));
    expect(staffPageOn.body.data).toMatchObject({ closed: false, state: "ACTIVE" });
  });

  it("恶意大量咨询防护：新建线程 IP 双窗口、单店每日兜底、跨线程发消息 IP 聚合、单店推送预算", async () => {
    const redis = await getGuestChatRedis();
    const ip = "203.0.113.55";
    const created: Array<{ threadId: string; token: string }> = [];

    // 1) 同一 IP 每分钟最多 5 个新线程，第 6 个返回 429 + Retry-After
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post("/api/v1/consumer/store-chat/threads")
        .set("X-Forwarded-For", ip)
        .send({ storeId: storeAId });
      expect(res.status).toBe(201);
      created.push({ threadId: res.body.data.threadId, token: res.body.data.token });
    }
    const blocked = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .set("X-Forwarded-For", ip)
      .send({ storeId: storeAId });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(blocked.headers["retry-after"]).toBeTruthy();

    // 2) 跨线程发消息也按 IP 聚合：3 条线程各发 7 条共 21 条，超出 IP 10 秒 20 条上限后 429
    let sent = 0;
    let ipSendBlocked: request.Response | null = null;
    for (let round = 0; round < 7 && !ipSendBlocked; round += 1) {
      for (let t = 0; t < 3; t += 1) {
        const res = await request(app)
          .post("/api/v1/consumer/store-chat/messages")
          .set("X-Forwarded-For", ip)
          .set(auth(created[t]!.token))
          .send({ kind: "TEXT", content: `刷屏消息 ${sent}`, clientMsgId: `inq:rl:${sent}` });
        if (res.status === 429) {
          ipSendBlocked = res;
          break;
        }
        expect(res.status).toBe(201);
        sent += 1;
      }
    }
    expect(ipSendBlocked).not.toBeNull();
    expect(ipSendBlocked!.status).toBe(429);
    expect(ipSendBlocked!.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(sent).toBe(20);

    // 3) 单店每日新建线程兜底：即使换 IP，达到当日上限后也拒绝新建
    const dayWindow = Math.floor(Date.now() / (24 * 60 * 60 * 1000));
    const storeDayKey = `ratelimit:store-inquiry-create-store:${storeAId}:${dayWindow}`;
    await redis.set(storeDayKey, "999", "PX", 60_000);
    const storeCapped = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .set("X-Forwarded-For", "203.0.113.56")
      .send({ storeId: storeAId });
    expect(storeCapped.status).toBe(429);
    expect(storeCapped.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    await redis.del(storeDayKey);

    // 3.5) IPv6 同 /56 网段轮换地址不能绕过建线程限流（第 6 次仍 429）
    for (let i = 0; i < 5; i += 1) {
      const v6 = i % 2 === 0 ? `2001:db8:1::${i + 1}` : `2001:db8:1:0:abcd::${i + 1}`;
      const res = await request(app)
        .post("/api/v1/consumer/store-chat/threads")
        .set("X-Forwarded-For", v6)
        .send({ storeId: storeAId });
      expect(res.status).toBe(201);
    }
    const v6Blocked = await request(app)
      .post("/api/v1/consumer/store-chat/threads")
      .set("X-Forwarded-For", "2001:db8:1:0:ffff::9")
      .send({ storeId: storeAId });
    expect(v6Blocked.status).toBe(429);

    // 3.8) 单店每分钟消息总量兜底：即使换 IP/换线程，达到单店阈值后也返回 429
    const msgWindow = Math.floor(Date.now() / 60_000);
    const storeSendKey = `ratelimit:store-inquiry-send-store:${storeAId}:${msgWindow}`;
    await redis.set(storeSendKey, "999", "PX", 60_000);
    const storeSendCapped = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set("X-Forwarded-For", "203.0.113.58")
      .set(auth(created[4]!.token))
      .send({ kind: "TEXT", content: "单店消息兜底", clientMsgId: "inq:rl:store-send" });
    expect(storeSendCapped.status).toBe(429);
    expect(storeSendCapped.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    await redis.del(storeSendKey);

    // 4) 单店推送预算：达到窗口上限后不再给员工发推送（消息仍入库/实时事件照常），返回 SUPPRESSED
    const pushWindowMs = 5 * 60 * 1000;
    const pushWindow = Math.floor(Date.now() / pushWindowMs);
    const storePushKey = `ratelimit:store-inquiry-push-store:${storeAId}:${pushWindow}`;
    await redis.set(storePushKey, "999", "PX", 60_000);
    const freshMsg = await request(app)
      .post("/api/v1/consumer/store-chat/messages")
      .set("X-Forwarded-For", "203.0.113.57")
      .set(auth(created[0]!.token))
      .send({ kind: "TEXT", content: "再来一条 bombardment", clientMsgId: "inq:rl:push" });
    expect(freshMsg.status).toBe(201);
    const messages: PushMessage[][] = [];
    const suppressed = await runGuestChatPushJob(
      {
        sessionId: created[0]!.threadId,
        storeId: storeAId,
        kind: "INITIAL",
        seq: freshMsg.body.data.seq as number,
        channel: "STORE",
      },
      {
        now: new Date(),
        sendPush: async (items) => {
          messages.push([...items]);
          return { sent: items.length, invalidTokens: [] };
        },
      },
    );
    expect(suppressed.status).toBe("SUPPRESSED");
    expect(messages).toHaveLength(0);
    await redis.del(storePushKey);

    const page = await request(app)
      .get("/api/v1/consumer/store-chat/messages")
      .set(auth(created[0]!.token));
    expect(page.status).toBe(200);
    expect(page.body.data.messages.some((m: { content?: string | null }) => m.content === "再来一条 bombardment")).toBe(true);
  });
});
