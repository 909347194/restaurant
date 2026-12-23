/**
 * 集成测试：门店全员群（对讲机式即时沟通）。
 * 覆盖：群信息自动派生（按门店，无建群/成员表）、发消息与姓名/角色快照、列表按门店隔离、
 *       幂等重试不重复落库、入参校验、门店外/只读账号不能发言。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let managerAToken = "";
let staffAToken = "";
let managerBToken = "";
let financeToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(name: string, role: string, storeId: string | null): Promise<string> {
  const phone = `136${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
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

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE store_chat_messages, operation_logs, refresh_tokens, employees,
       stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("CHAT_A", "群聊测试A店");
  storeBId = await newStore("CHAT_B", "群聊测试B店");

  managerAToken = await activeEmployee("群聊店长A", ROLE_CODES.STORE_MANAGER, storeAId);
  staffAToken = await activeEmployee("群聊员工A", ROLE_CODES.STAFF, storeAId);
  managerBToken = await activeEmployee("群聊店长B", ROLE_CODES.STORE_MANAGER, storeBId);
  financeToken = await activeEmployee("群聊财务", ROLE_CODES.FINANCE, null);
});

afterAll(async () => {
  await pool.end();
});

describe("门店群：自动派生", () => {
  it("本店员工 GET /chat/store 直接拿到本店全员群信息（无需建群）", async () => {
    const res = await request(app).get("/api/v1/chat/store").set(auth(staffAToken));
    expect(res.status).toBe(200);
    expect(res.body.data.storeId).toBe(storeAId);
    expect(res.body.data.storeName).toBe("群聊测试A店");
    expect(res.body.data.memberCount).toBe(2);
    expect(res.body.data.canSend).toBe(true);
  });

  it("总部账号未绑定门店：无门店群（403 可读提示）", async () => {
    const res = await request(app).get("/api/v1/chat/store").set(auth(financeToken));
    expect(res.status).toBe(403);
    expect(res.body.message).toContain("总部账号未绑定门店");
  });
});

describe("门店群：发消息与实时契约", () => {
  it("员工可发言，返回发送人姓名与角色快照", async () => {
    const res = await request(app).post("/api/v1/chat/messages").set(auth(staffAToken)).send({
      storeId: storeAId,
      content: "  前厅需要支援，谁来帮下忙  ",
      clientMsgId: "client-msg-0001",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.senderName).toBe("群聊员工A");
    expect(res.body.data.senderRoles).toEqual([ROLE_CODES.STAFF]);
    expect(res.body.data.content).toBe("前厅需要支援，谁来帮下忙");
  });

  it("同 clientMsgId 重试幂等：不重复落库、返回同一条", async () => {
    const first = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(managerAToken))
      .send({ storeId: storeAId, content: "收到，马上到", clientMsgId: "client-msg-0002" });
    expect(first.status).toBe(201);
    const retry = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(managerAToken))
      .send({ storeId: storeAId, content: "收到，马上到", clientMsgId: "client-msg-0002" });
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(first.body.data.id);

    const list = await request(app)
      .get("/api/v1/chat/messages")
      .query({ storeId: storeAId })
      .set(auth(staffAToken));
    expect(list.status).toBe(200);
    expect(list.body.data.messages).toHaveLength(2);
    expect(list.body.data.messages.map((m: { content: string }) => m.content)).toEqual([
      "前厅需要支援，谁来帮下忙",
      "收到，马上到",
    ]);
    expect(list.body.data.hasMore).toBe(false);
  });

  it("空内容 / 超长内容被校验拦截", async () => {
    const empty = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, content: "   ", clientMsgId: "client-msg-0003" });
    expect(empty.status).toBe(400);
    const tooLong = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, content: "字".repeat(501), clientMsgId: "client-msg-0004" });
    expect(tooLong.status).toBe(400);
  });

  it("非法控制字符被拦截；同一员工短时间连发刷屏被 429，其他员工正常发言不受影响", async () => {
    const bad = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, content: "正常\u0007响铃", clientMsgId: "client-msg-ctrl" });
    expect(bad.status).toBe(400);

    const flooder = await activeEmployee("刷屏测试员工", ROLE_CODES.STAFF, storeBId);
    for (let i = 0; i < 6; i += 1) {
      const res = await request(app)
        .post("/api/v1/chat/messages")
        .set(auth(flooder))
        .send({ storeId: storeBId, content: `连续刷屏 ${i}`, clientMsgId: `flood-msg-${i}-${Date.now()}` });
      expect(res.status).toBe(201);
    }
    const blocked = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(flooder))
      .send({ storeId: storeBId, content: "第 7 条", clientMsgId: `flood-msg-6-${Date.now()}` });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe(42900);
    expect(blocked.headers["retry-after"]).toBeTruthy();

    const normal = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(managerBToken))
      .send({ storeId: storeBId, content: "他人正常发言", clientMsgId: "client-msg-normal" });
    expect(normal.status).toBe(201);
  });

  it("游标分页：limit=1 时 hasMore=true 且返回最新一条，before 可翻到更早", async () => {
    const latest = await request(app)
      .get("/api/v1/chat/messages")
      .query({ storeId: storeAId, limit: 1 })
      .set(auth(staffAToken));
    expect(latest.status).toBe(200);
    expect(latest.body.data.hasMore).toBe(true);
    expect(latest.body.data.messages).toHaveLength(1);
    const newest = latest.body.data.messages[0];

    const older = await request(app)
      .get("/api/v1/chat/messages")
      .query({ storeId: storeAId, limit: 1, before: newest.createdAt })
      .set(auth(staffAToken));
    expect(older.status).toBe(200);
    expect(older.body.data.messages[0].content).toBe("前厅需要支援，谁来帮下忙");
    expect(older.body.data.hasMore).toBe(false);
  });
});

describe("门店群：隔离与写门槛", () => {
  it("B 店店长看不到 A 店群消息，也不能往 A 店群发言", async () => {
    const list = await request(app)
      .get("/api/v1/chat/messages")
      .query({ storeId: storeAId })
      .set(auth(managerBToken));
    expect(list.status).toBe(403);
    const send = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(managerBToken))
      .send({ storeId: storeAId, content: "跨店发言", clientMsgId: "client-msg-0005" });
    expect(send.status).toBe(403);
  });

  it("总部职能域（财务）可跨店发言：201，发送人按服务端身份快照（2026-12-21 口径）", async () => {
    const send = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(financeToken))
      .send({ storeId: storeAId, content: "财务发言", clientMsgId: "client-msg-0006" });
    expect(send.status).toBe(201);
    expect(send.body.data.senderName).toBe("群聊财务");
    expect(send.body.data.senderRoles).toContain(ROLE_CODES.FINANCE);
    expect(send.body.data.storeId).toBe(storeAId);
  });

  it("超管可在任意可见门店群发言：201（2026-12-21 口径）", async () => {
    const send = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(superToken))
      .send({ storeId: storeAId, content: "超管发言", clientMsgId: "client-msg-0007" });
    expect(send.status).toBe(201);
    expect(send.body.data.storeId).toBe(storeAId);
  });

  it("未登录不可访问", async () => {
    const res = await request(app).get("/api/v1/chat/store");
    expect(res.status).toBe(401);
  });
});

describe("群聊列表 GET /chat/groups（总部视角）", () => {
  it("门店员工：只返回本店 1 条，canSend=true，带成员数", async () => {
    const res = await request(app).get("/api/v1/chat/groups").set(auth(staffAToken));
    expect(res.status).toBe(200);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].storeId).toBe(storeAId);
    expect(res.body.data.items[0].storeName).toBe("群聊测试A店");
    expect(res.body.data.items[0].canSend).toBe(true);
    expect(res.body.data.items[0].memberCount).toBe(2);
    expect(typeof res.body.data.totalUnread).toBe("number");
  });

  it("总部职能域（财务 / 超管）：返回全部门店群，每条 canSend=true（可跨店发言）", async () => {
    for (const token of [financeToken, superToken]) {
      const res = await request(app).get("/api/v1/chat/groups").set(auth(token));
      expect(res.status).toBe(200);
      const ids = res.body.data.items.map((i: { storeId: string }) => i.storeId).sort();
      expect(ids).toEqual([storeAId, storeBId].sort());
      for (const item of res.body.data.items) {
        expect(item.canSend).toBe(true);
        expect(typeof item.memberCount).toBe("number");
        expect(typeof item.unreadCount).toBe("number");
      }
    }
  });

  it("最新消息摘要与排序：A 店有新消息 → 列表能看到摘要，且 A 店排在前面", async () => {
    const send = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(staffAToken))
      .send({ storeId: storeAId, content: "列表摘要验证", clientMsgId: "groups-msg-0001" });
    expect(send.status).toBe(201);

    const res = await request(app).get("/api/v1/chat/groups").set(auth(financeToken));
    expect(res.status).toBe(200);
    expect(res.body.data.items[0].storeId).toBe(storeAId);
    const a = res.body.data.items[0];
    expect(a.lastMessage.content).toBe("列表摘要验证");
    expect(a.lastMessage.senderName).toBe("群聊员工A");
    const b = res.body.data.items.find((i: { storeId: string }) => i.storeId === storeBId);
    expect(b.lastMessage === null || typeof b.lastMessage === "object").toBe(true);
  });

  it("未登录 401", async () => {
    const res = await request(app).get("/api/v1/chat/groups");
    expect(res.status).toBe(401);
  });
});

describe("门店群信息 GET /chat/store?storeId=（总部进入指定门店群）", () => {
  it("总部职能域按 storeId 查看任意门店群：返回该店群信息且可发言", async () => {
    for (const token of [financeToken, superToken]) {
      const res = await request(app).get(`/api/v1/chat/store?storeId=${storeBId}`).set(auth(token));
      expect(res.status).toBe(200);
      expect(res.body.data.storeId).toBe(storeBId);
      expect(res.body.data.storeName).toBe("群聊测试B店");
      expect(res.body.data.canSend).toBe(true);
    }
  });

  it("门店员工只能查看本店：指定他店 403，指定本店 200", async () => {
    const other = await request(app)
      .get(`/api/v1/chat/store?storeId=${storeBId}`)
      .set(auth(staffAToken));
    expect(other.status).toBe(403);
    const own = await request(app)
      .get(`/api/v1/chat/store?storeId=${storeAId}`)
      .set(auth(staffAToken));
    expect(own.status).toBe(200);
    expect(own.body.data.storeId).toBe(storeAId);
  });
});
