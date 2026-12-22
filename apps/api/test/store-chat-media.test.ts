/**
 * 集成测试：门店群图片消息 + 语音对讲（Socket 瞬时广播）+ 90 天保留期清理。
 * - 图片：JPEG 校验、本地写盘与静态访问、幂等重试、越权拦截、过期清理同步删文件；
 * - 语音：不落库、不写文件，只向同店其他在线连接广播；跨店账号被拒；总部职能域可按数据范围跨店发言；
 * - 保留期：过期消息查询不可见，定时清理删除 DB 行与图片文件。
 */
import { createServer, type Server as HttpServer } from "node:http";
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ROLE_CODES,
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type StoreChatImageOriginalPayload,
  type StoreChatMessage,
  type StoreChatVoiceMessage,
  type StoreChatVoiceSendAck,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";
import { closeSocket, initSocket } from "../src/infra/socket/socket.gateway.js";
import { closeRedis } from "../src/infra/cache/redis.client.js";
import { runChatRetentionOnce } from "../src/core/jobs/chat-retention.js";
import { decodeChatImageBase64, deleteChatImageByUrl } from "../src/modules/chat/chat.media.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let httpServer: HttpServer;
let port = 0;
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let managerAToken = "";
let staffA1Token = "";
let staffA2Token = "";
let staffBToken = "";
let financeToken = "";
const createdImageUrls: string[] = [];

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

async function activeEmployee(name: string, role: string, storeId: string | null): Promise<string> {
  const phone = `137${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const created = await request(app)
    .post("/api/v1/employees")
    .set(auth(superToken))
    .send({
      name,
      phone,
      roles: [role],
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

/** 构造最小合法 JPEG（FF D8 FF 开头，>128 字节），仅用于校验魔数与落盘链路 */
function fakeJpegBase64(): string {
  const buffer = fakeJpegBuffer();
  return buffer.toString("base64");
}

function fakeJpegBuffer(fill = 0x41, size = 180): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from("JFIF\0", "binary"),
    Buffer.alloc(size, fill),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** 构造最小合法 PNG（PNG 签名 + >128 字节） */
function fakePngBuffer(size = 512): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(size, 0x51),
  ]);
}

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const s = clientIo(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      auth: { token: `Bearer ${token}` },
      reconnection: false,
    });
    s.on("connect", () => resolve(s));
    s.on("connect_error", (err) => reject(err));
  });
}

function onceEvent<T>(s: ClientSocket, event: string, ms = 4_000): Promise<T> {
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

function emitVoiceWithAck(
  s: ClientSocket,
  payload: unknown,
): Promise<StoreChatVoiceSendAck> {
  return new Promise((resolve) => {
    s.emit(SOCKET_CLIENT_EVENTS.STORE_CHAT_VOICE_SEND, payload, (ack: StoreChatVoiceSendAck) =>
      resolve(ack),
    );
  });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE store_chat_messages, store_chat_read_states, operation_logs, refresh_tokens, employees,
       stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("MEDIA_A", "群媒体测试A店");
  storeBId = await newStore("MEDIA_B", "群媒体测试B店");
  managerAToken = await activeEmployee("媒体店长A", ROLE_CODES.STORE_MANAGER, storeAId);
  staffA1Token = await activeEmployee("媒体员工A1", ROLE_CODES.STAFF, storeAId);
  staffA2Token = await activeEmployee("媒体员工A2", ROLE_CODES.STAFF, storeAId);
  staffBToken = await activeEmployee("媒体员工B", ROLE_CODES.STAFF, storeBId);
  financeToken = await activeEmployee("媒体财务", ROLE_CODES.FINANCE, null);

  httpServer = createServer(app);
  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  const address = httpServer.address();
  port = typeof address === "object" && address ? address.port : 0;
  initSocket(httpServer);
});

afterAll(async () => {
  for (const url of createdImageUrls) {
    await deleteChatImageByUrl(url).catch(() => undefined);
  }
  await closeSocket();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await closeRedis();
  await pool.end();
});

describe("门店群：拍照图片消息", () => {
  it("员工上传 JPEG：写本地文件、落库为 IMAGE 消息并可通过 URL 访问", async () => {
    const base64 = fakeJpegBase64();
    const res = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffA1Token))
      .send({
        storeId: storeAId,
        clientMsgId: "image-msg-0001",
        imageBase64: base64,
        width: 1280,
        height: 960,
      });
    expect(res.status).toBe(201);
    const message = res.body.data as StoreChatMessage;
    expect(message.kind).toBe("IMAGE");
    expect(message.content).toBe("[图片]");
    expect(message.senderName).toBe("媒体员工A1");
    expect(message.imageWidth).toBe(1280);
    expect(message.imageHeight).toBe(960);
    expect(res.body.data.originalUrl).toBeNull();
    expect(res.body.data.originalStatus).toBe("NONE");
    expect(message.imageUrl).toMatch(
      /^\/uploads\/chat\/[0-9a-f-]{36}\.jpg\?exp=\d+&sig=[A-Za-z0-9_-]+$/,
    );
    createdImageUrls.push(message.imageUrl as string);

    // 私有访问：无签名/篡改签名/过期签名一律 403
    const barePath = (message.imageUrl as string).split("?")[0] as string;
    expect((await request(app).get(barePath)).status).toBe(403);
    expect((await request(app).get(`${barePath}?exp=9999999999&sig=bad`)).status).toBe(403);
    expect(
      (await request(app).get(`${barePath}?exp=1&sig=${(message.imageUrl as string).split("sig=")[1]}`))
        .status,
    ).toBe(403);

    const fileRes = await request(app).get(message.imageUrl as string);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers["content-type"]).toContain("image/jpeg");
    expect(fileRes.headers["x-content-type-options"]).toBe("nosniff");

    const list = await request(app)
      .get("/api/v1/chat/messages")
      .query({ storeId: storeAId })
      .set(auth(staffA2Token));
    expect(list.status).toBe(200);
    const found = (list.body.data.messages as StoreChatMessage[]).find((m) => m.id === message.id);
    expect(found?.kind).toBe("IMAGE");
    expect((found?.imageUrl as string).split("?")[0]).toBe((message.imageUrl as string).split("?")[0]);

    const groups = await request(app).get("/api/v1/chat/groups").set(auth(staffA2Token));
    expect(groups.status).toBe(200);
    expect(groups.body.data.items[0].lastMessage.content).toBe("[图片]");
    expect(decodeChatImageBase64(base64).length).toBeGreaterThan(128);
  });

  it("同 clientMsgId 重试幂等：返回同一条、不重复写文件与落库", async () => {
    const payload = {
      storeId: storeAId,
      clientMsgId: "image-msg-0002",
      imageBase64: fakeJpegBase64(),
      width: 800,
      height: 600,
    };
    const first = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(managerAToken))
      .send(payload);
    expect(first.status).toBe(201);
    createdImageUrls.push(first.body.data.imageUrl as string);

    const retry = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(managerAToken))
      .send(payload);
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(first.body.data.id);
    expect((retry.body.data.imageUrl as string).split("?")[0]).toBe(
      (first.body.data.imageUrl as string).split("?")[0],
    );

    const count = await pool.query(
      `SELECT count(*)::int AS total FROM store_chat_messages
        WHERE store_id = $1 AND sender_id = (SELECT id FROM employees WHERE name = $2)
          AND client_msg_id = $3`,
      [storeAId, "媒体店长A", "image-msg-0002"],
    );
    expect(count.rows[0].total).toBe(1);
  });

  it("非 JPEG 数据被拒、跨店账号不能往本店发图", async () => {
    const pngLike = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(180, 0x42),
    ]).toString("base64");
    const invalid = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffA1Token))
      .send({
        storeId: storeAId,
        clientMsgId: "image-msg-bad-01",
        imageBase64: pngLike,
        width: 800,
        height: 600,
      });
    expect(invalid.status).toBe(400);

    const forbidden = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffBToken))
      .send({
        storeId: storeAId,
        clientMsgId: "image-msg-bad-02",
        imageBase64: fakeJpegBase64(),
        width: 800,
        height: 600,
      });
    expect(forbidden.status).toBe(403);
  });

  it("保留期 90 天：过期消息不再返回，清理任务同时删 DB 行与图片文件", async () => {
    const oldUpload = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffA1Token))
      .send({
        storeId: storeAId,
        clientMsgId: "image-msg-old-01",
        imageBase64: fakeJpegBase64(),
        width: 640,
        height: 480,
      });
    expect(oldUpload.status).toBe(201);
    const oldMessage = oldUpload.body.data as StoreChatMessage;
    createdImageUrls.push(oldMessage.imageUrl as string);
    const oldOriginal = await request(app)
      .post(`/api/v1/chat/images/${oldMessage.id}/original`)
      .set(auth(staffA1Token))
      .set("Content-Type", "image/jpeg")
      .send(fakeJpegBuffer(0x61, 512));
    expect(oldOriginal.status).toBe(200);
    const oldOriginalUrl = oldOriginal.body.data.originalUrl as string;
    createdImageUrls.push(oldOriginalUrl);

    const freshUpload = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffA1Token))
      .send({
        storeId: storeAId,
        clientMsgId: "image-msg-fresh-01",
        imageBase64: fakeJpegBase64(),
        width: 640,
        height: 480,
      });
    expect(freshUpload.status).toBe(201);
    const freshMessage = freshUpload.body.data as StoreChatMessage;
    createdImageUrls.push(freshMessage.imageUrl as string);
    const freshOriginal = await request(app)
      .post(`/api/v1/chat/images/${freshMessage.id}/original`)
      .set(auth(staffA1Token))
      .set("Content-Type", "image/jpeg")
      .send(fakeJpegBuffer(0x62, 512));
    expect(freshOriginal.status).toBe(200);
    const freshOriginalUrl = freshOriginal.body.data.originalUrl as string;
    createdImageUrls.push(freshOriginalUrl);

    await pool.query(
      "UPDATE store_chat_messages SET created_at = now() - interval '91 days' WHERE id = $1",
      [oldMessage.id],
    );

    // 清理前查询就已经过滤掉过期消息
    const listBefore = await request(app)
      .get("/api/v1/chat/messages")
      .query({ storeId: storeAId, limit: 100 })
      .set(auth(staffA1Token));
    expect(listBefore.status).toBe(200);
    const idsBefore = (listBefore.body.data.messages as StoreChatMessage[]).map((m) => m.id);
    expect(idsBefore).not.toContain(oldMessage.id);
    expect(idsBefore).toContain(freshMessage.id);

    const removed = await runChatRetentionOnce();
    expect(removed).toBeGreaterThanOrEqual(1);

    const row = await pool.query("SELECT 1 FROM store_chat_messages WHERE id = $1", [
      oldMessage.id,
    ]);
    expect(row.rowCount).toBe(0);
    const oldFile = await request(app).get(oldMessage.imageUrl as string);
    expect(oldFile.status).toBe(404);
    // 过期消息的原图随同消息行一起删除（不留下可被猜测/访问的孤儿原图）
    const oldOriginalFile = await request(app).get(oldOriginalUrl);
    expect(oldOriginalFile.status).toBe(404);
    const freshFile = await request(app).get(freshMessage.imageUrl as string);
    expect(freshFile.status).toBe(200);
    const freshOriginalFile = await request(app).get(freshOriginalUrl);
    expect(freshOriginalFile.status).toBe(200);
  });
});

describe("门店群：图片原图补传（上传压缩图，保存相册用原图）", () => {
  it("发送人补传原图：消息带 originalUrl、原图字节可访问、同店成员收到静默就绪事件", async () => {
    const sent = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffA1Token))
      .send({
        storeId: storeAId,
        clientMsgId: "image-orig-0001",
        imageBase64: fakeJpegBase64(),
        width: 1280,
        height: 960,
      });
    expect(sent.status).toBe(201);
    const message = sent.body.data as StoreChatMessage;
    createdImageUrls.push(message.imageUrl as string);
    expect(message.originalUrl).toBeNull();
    expect(message.originalStatus).toBe("NONE");

    const receiver = await connect(staffA2Token);
    try {
      const originalBuffer = fakeJpegBuffer(0x37, 4096);
      const eventPromise = onceEvent<StoreChatImageOriginalPayload>(
        receiver,
        SOCKET_EVENTS.STORE_CHAT_IMAGE_ORIGINAL,
      );
      const uploaded = await request(app)
        .post(`/api/v1/chat/images/${message.id}/original`)
        .set(auth(staffA1Token))
        .set("Content-Type", "image/jpeg")
        .send(originalBuffer);
      expect(uploaded.status).toBe(200);
      const updated = uploaded.body.data as StoreChatMessage;
      expect(updated.id).toBe(message.id);
      expect(updated.imageUrl).toMatch(/^\/uploads\/chat\/[0-9a-f-]{36}\.jpg\?exp=\d+&sig=/);
      expect((updated.imageUrl as string).split("?")[0]).toBe((message.imageUrl as string).split("?")[0]);
      expect(updated.originalUrl).toMatch(
        /^\/uploads\/chat\/[0-9a-f-]{36}-orig\.jpg\?exp=\d+&sig=[A-Za-z0-9_-]+$/,
      );
      expect(updated.originalStatus).toBe("READY");
      createdImageUrls.push(updated.originalUrl as string);

      const event = await eventPromise;
      expect(event).toEqual({
        storeId: storeAId,
        messageId: message.id,
        originalUrl: updated.originalUrl,
      });

      const originalRes = await request(app).get(updated.originalUrl as string);
      expect(originalRes.status).toBe(200);
      expect(originalRes.headers["content-type"]).toContain("image/jpeg");
      expect(originalRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(Buffer.compare(originalRes.body as Buffer, originalBuffer)).toBe(0);

      // 其他同店成员拉历史时能拿到原图地址（长按保存优先下载它）
      const list = await request(app)
        .get("/api/v1/chat/messages")
        .query({ storeId: storeAId, limit: 100 })
        .set(auth(staffA2Token));
      expect(list.status).toBe(200);
      const found = (list.body.data.messages as StoreChatMessage[]).find(
        (m) => m.id === message.id,
      );
      expect(found?.originalStatus).toBe("READY");
      expect((found?.imageUrl as string).split("?")[0]).toBe((message.imageUrl as string).split("?")[0]);
      expect((found?.originalUrl as string).split("?")[0]).toBe(
        (updated.originalUrl as string).split("?")[0],
      );
      const foundOriginalRes = await request(app).get(found?.originalUrl as string);
      expect(foundOriginalRes.status).toBe(200);

      // 重复上传幂等：返回已有原图地址，不再覆盖
      const duplicate = await request(app)
        .post(`/api/v1/chat/images/${message.id}/original`)
        .set(auth(staffA1Token))
        .set("Content-Type", "image/jpeg")
        .send(fakeJpegBuffer(0x55, 2048));
      expect(duplicate.status).toBe(200);
      expect((duplicate.body.data.originalUrl as string).split("?")[0]).toBe(
        (updated.originalUrl as string).split("?")[0],
      );
      expect(duplicate.body.data.originalStatus).toBe("READY");
    } finally {
      receiver.disconnect();
    }
  });

  it("原图支持 PNG；非发送人、非法内容被拒", async () => {
    const sent = await request(app)
      .post("/api/v1/chat/images")
      .set(auth(staffA1Token))
      .send({
        storeId: storeAId,
        clientMsgId: "image-orig-png-01",
        imageBase64: fakeJpegBase64(),
        width: 800,
        height: 600,
      });
    expect(sent.status).toBe(201);
    const message = sent.body.data as StoreChatMessage;
    createdImageUrls.push(message.imageUrl as string);

    // 非发送人（同店其他员工）不能补传原图
    const forbidden = await request(app)
      .post(`/api/v1/chat/images/${message.id}/original`)
      .set(auth(staffA2Token))
      .set("Content-Type", "image/jpeg")
      .send(fakeJpegBuffer());
    expect(forbidden.status).toBe(403);

    // 伪装成 image/jpeg 的 HTML 内容被魔数校验拦下
    const invalid = await request(app)
      .post(`/api/v1/chat/images/${message.id}/original`)
      .set(auth(staffA1Token))
      .set("Content-Type", "image/jpeg")
      .send(Buffer.from("<html><script>alert(1)</script></html>".repeat(8)));
    expect(invalid.status).toBe(400);

    const pngBuffer = fakePngBuffer();
    const png = await request(app)
      .post(`/api/v1/chat/images/${message.id}/original`)
      .set(auth(staffA1Token))
      .set("Content-Type", "image/png")
      .send(pngBuffer);
    expect(png.status).toBe(200);
    const updated = png.body.data as StoreChatMessage;
    expect(updated.originalUrl).toMatch(
      /^\/uploads\/chat\/[0-9a-f-]{36}-orig\.png\?exp=\d+&sig=[A-Za-z0-9_-]+$/,
    );
    expect(updated.originalStatus).toBe("READY");
    createdImageUrls.push(updated.originalUrl as string);

    const pngRes = await request(app).get(updated.originalUrl as string);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers["content-type"]).toContain("image/png");
    expect(Buffer.compare(pngRes.body as Buffer, pngBuffer)).toBe(0);
  });
});

describe("门店群：流式二进制上传与原图状态机", () => {
  it("二进制流上传压缩图（hasOriginal=true）：originalStatus=PENDING，补传原图后变 READY", async () => {
    const sent = await request(app)
      .post("/api/v1/chat/images/binary")
      .query({
        storeId: storeAId,
        clientMsgId: "image-bin-0001",
        width: 1024,
        height: 768,
        hasOriginal: "true",
      })
      .set(auth(staffA1Token))
      .set("Content-Type", "image/jpeg")
      .send(fakeJpegBuffer(0x4a, 2048));
    expect(sent.status).toBe(201);
    const message = sent.body.data as StoreChatMessage;
    expect(message.kind).toBe("IMAGE");
    expect(message.originalUrl).toBeNull();
    expect(message.originalStatus).toBe("PENDING");
    expect(message.imageUrl).toMatch(/^\/uploads\/chat\/[0-9a-f-]{36}\.jpg\?exp=\d+&sig=/);
    createdImageUrls.push(message.imageUrl as string);

    const imageRes = await request(app).get(message.imageUrl as string);
    expect(imageRes.status).toBe(200);
    expect(imageRes.headers["content-type"]).toContain("image/jpeg");

    // 同 clientMsgId 重试仍返回同一条，不重复落库
    const retry = await request(app)
      .post("/api/v1/chat/images/binary")
      .query({ storeId: storeAId, clientMsgId: "image-bin-0001", width: 1024, height: 768 })
      .set(auth(staffA1Token))
      .set("Content-Type", "image/jpeg")
      .send(fakeJpegBuffer(0x4b, 1024));
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(message.id);

    const original = await request(app)
      .post(`/api/v1/chat/images/${message.id}/original`)
      .set(auth(staffA1Token))
      .set("Content-Type", "image/webp")
      .send(
        Buffer.concat([
          Buffer.from("RIFF"),
          Buffer.alloc(4, 0),
          Buffer.from("WEBP"),
          Buffer.alloc(1024, 0x77),
        ]),
      );
    expect(original.status).toBe(200);
    expect(original.body.data.originalStatus).toBe("READY");
    expect(original.body.data.originalUrl).toMatch(
      /^\/uploads\/chat\/[0-9a-f-]{36}-orig\.webp\?exp=\d+&sig=/,
    );
    createdImageUrls.push(original.body.data.originalUrl as string);
  });

  it("二进制流上传拒绝非 JPEG / 伪装内容，不产生消息", async () => {
    const wrongType = await request(app)
      .post("/api/v1/chat/images/binary")
      .query({ storeId: storeAId, clientMsgId: "image-bin-bad-01", width: 640, height: 480 })
      .set(auth(staffA1Token))
      .set("Content-Type", "image/png")
      .send(fakePngBuffer());
    expect(wrongType.status).toBe(400);

    const fakeJpeg = await request(app)
      .post("/api/v1/chat/images/binary")
      .query({ storeId: storeAId, clientMsgId: "image-bin-bad-02", width: 640, height: 480 })
      .set(auth(staffA1Token))
      .set("Content-Type", "image/jpeg")
      .send(Buffer.from("<html><script>alert(1)</script></html>".repeat(8)));
    expect(fakeJpeg.status).toBe(400);

    const count = await pool.query(
      "SELECT count(*)::int AS total FROM store_chat_messages WHERE client_msg_id IN ($1, $2)",
      ["image-bin-bad-01", "image-bin-bad-02"],
    );
    expect(count.rows[0].total).toBe(0);
  });
});

describe("门店群：语音对讲（Socket 瞬时广播，不落库）", () => {
  it("同店其他在线员工收到语音；发送者不回环；数据库不新增消息", async () => {
    const sender = await connect(staffA1Token);
    const receiver = await connect(staffA2Token);
    try {
      let senderGotEcho = false;
      sender.on(SOCKET_EVENTS.STORE_CHAT_VOICE, () => {
        senderGotEcho = true;
      });
      const before = await pool.query(
        "SELECT count(*)::int AS total FROM store_chat_messages WHERE store_id = $1",
        [storeAId],
      );
      const audioBase64 = Buffer.from("voice-payload-for-test-".repeat(4)).toString("base64");
      const receivedPromise = onceEvent<StoreChatVoiceMessage>(
        receiver,
        SOCKET_EVENTS.STORE_CHAT_VOICE,
      );
      const ack = await emitVoiceWithAck(sender, {
        storeId: storeAId,
        clientMsgId: "voice-msg-0001",
        durationMs: 3200,
        mimeType: "audio/mp4",
        audioBase64,
      });
      expect(ack.ok).toBe(true);
      expect(ack.id).toMatch(/^voice-/);
      const received = await receivedPromise;
      expect(received.id).toBe(ack.id);
      expect(received.clientMsgId).toBe("voice-msg-0001");
      expect(received.senderName).toBe("媒体员工A1");
      expect(received.durationMs).toBe(3200);
      expect(received.audioBase64).toBe(audioBase64);

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(senderGotEcho).toBe(false);
      const after = await pool.query(
        "SELECT count(*)::int AS total FROM store_chat_messages WHERE store_id = $1",
        [storeAId],
      );
      expect(after.rows[0].total).toBe(before.rows[0].total);
    } finally {
      sender.disconnect();
      receiver.disconnect();
    }
  });

  it("跨店账号发语音被拒且不广播；总部职能域可按数据范围跨店发言", async () => {
    const receiver = await connect(staffA2Token);
    const outsider = await connect(staffBToken);
    const finance = await connect(financeToken);
    try {
      const audioBase64 = Buffer.from("voice-payload-for-test-".repeat(4)).toString("base64");
      const outsiderAck = await emitVoiceWithAck(outsider, {
        storeId: storeAId,
        clientMsgId: "voice-msg-bad-01",
        durationMs: 2000,
        mimeType: "audio/mp4",
        audioBase64,
      });
      expect(outsiderAck.ok).toBe(false);
      expect(outsiderAck.error).toContain("无权");

      const got = onceEvent<StoreChatVoiceMessage>(receiver, SOCKET_EVENTS.STORE_CHAT_VOICE);
      const financeAck = await emitVoiceWithAck(finance, {
        storeId: storeAId,
        clientMsgId: "voice-msg-hq-0001",
        durationMs: 2100,
        mimeType: "audio/mp4",
        audioBase64,
      });
      expect(financeAck.ok).toBe(true);
      const message = await got;
      expect(message.senderName).toBe("媒体财务");
      expect(message.senderRoles).toContain(ROLE_CODES.FINANCE);
    } finally {
      receiver.disconnect();
      outsider.disconnect();
      finance.disconnect();
    }
  });

  it("语音过短/格式非法被 ack 拒绝，不向群里广播", async () => {
    const sender = await connect(staffA1Token);
    const receiver = await connect(staffA2Token);
    try {
      let received = false;
      receiver.on(SOCKET_EVENTS.STORE_CHAT_VOICE, () => {
        received = true;
      });
      const ack = await emitVoiceWithAck(sender, {
        storeId: storeAId,
        clientMsgId: "voice-msg-short-01",
        durationMs: 300,
        mimeType: "audio/mp4",
        audioBase64: Buffer.from("x".repeat(60)).toString("base64"),
      });
      expect(ack.ok).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(received).toBe(false);
    } finally {
      sender.disconnect();
      receiver.disconnect();
    }
  });
});