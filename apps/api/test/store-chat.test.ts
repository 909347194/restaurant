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
    const res = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(staffAToken))
      .send({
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

  it("财务只读：不能发言（403）", async () => {
    const send = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(financeToken))
      .send({ storeId: storeAId, content: "财务发言", clientMsgId: "client-msg-0006" });
    expect(send.status).toBe(403);
    expect(send.body.message).toContain("只读");
  });

  it("超管不在门店群内：不能以「本店员工」身份发言（403）", async () => {
    const send = await request(app)
      .post("/api/v1/chat/messages")
      .set(auth(superToken))
      .send({ storeId: storeAId, content: "超管发言", clientMsgId: "client-msg-0007" });
    expect(send.status).toBe(403);
    expect(send.body.message).toContain("本店在职员工");
  });

  it("未登录不可访问", async () => {
    const res = await request(app).get("/api/v1/chat/store");
    expect(res.status).toBe(401);
  });
});
