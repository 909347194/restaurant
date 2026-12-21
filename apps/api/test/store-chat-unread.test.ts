/**
 * 集成测试：门店群未读（M7）。
 * 覆盖：没有已读基线时不报未读、打开群聊标记已读后别人发消息累计未读、
 *       自己的消息永远不算未读、标记已读后归零且幂等、已读时间只前进不倒退、
 *       别店消息不串店、总部账号（无门店群）返回 0 不报错、非本店员工不能标记本店已读、
 *       入参校验与未登录 401。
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
let staffAToken = "";
let managerAToken = "";
let staffBToken = "";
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
  const phone = `135${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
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

/** 发一条门店群消息（不关心返回值，只需落库） */
async function send(token: string, storeId: string, content: string, clientMsgId: string) {
  const res = await request(app)
    .post("/api/v1/chat/messages")
    .set(auth(token))
    .send({ storeId, content, clientMsgId });
  expect(res.status).toBe(201);
  return res.body.data as { id: string; createdAt: string };
}

async function unreadOf(token: string): Promise<number> {
  const res = await request(app).get("/api/v1/chat/unread").set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data.unreadCount as number;
}

async function markRead(token: string, storeId: string) {
  return request(app).post("/api/v1/chat/read").set(auth(token)).send({ storeId });
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE store_chat_read_states, store_chat_messages, operation_logs, refresh_tokens,
       employees, stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("UNREAD_A", "未读测试A店");
  storeBId = await newStore("UNREAD_B", "未读测试B店");

  staffAToken = await activeEmployee("未读员工A", ROLE_CODES.STAFF, storeAId);
  managerAToken = await activeEmployee("未读店长A", ROLE_CODES.STORE_MANAGER, storeAId);
  staffBToken = await activeEmployee("未读员工B", ROLE_CODES.STAFF, storeBId);
  financeToken = await activeEmployee("未读财务", ROLE_CODES.FINANCE, null);
});

afterAll(async () => {
  await pool.end();
});

describe("门店群未读：口径", () => {
  it("未登录 401；总部账号没有门店群返回 unreadCount=0 而不是报错", async () => {
    const anonymous = await request(app).get("/api/v1/chat/unread");
    expect(anonymous.status).toBe(401);

    const hq = await request(app).get("/api/v1/chat/unread").set(auth(financeToken));
    expect(hq.status).toBe(200);
    expect(hq.body.data).toEqual({ storeId: null, unreadCount: 0 });
  });

  it("从未打开过群聊（没有已读基线）：历史消息不算未读", async () => {
    await send(managerAToken, storeAId, "开门前先把地拖了", "unread-msg-0001");
    await send(managerAToken, storeAId, "今天中午有包场", "unread-msg-0002");
    expect(await unreadOf(staffAToken)).toBe(0);
  });

  it("打开群聊标记已读后：别人发的消息累计为未读，自己的消息不算", async () => {
    const marked = await markRead(staffAToken, storeAId);
    expect(marked.status).toBe(200);
    expect(marked.body.data).toEqual({ storeId: storeAId, unreadCount: 0 });

    await send(managerAToken, storeAId, "A 区换台布", "unread-msg-0003");
    await send(managerAToken, storeAId, "外卖打包盒快没了", "unread-msg-0004");
    expect(await unreadOf(staffAToken)).toBe(2);

    // 员工自己发一条：自己的消息永远不算自己的未读（仍是 2），但同店店长会看到 +1
    await markRead(managerAToken, storeAId);
    await send(staffAToken, storeAId, "打包盒我下班顺便买回来", "unread-msg-0005");
    expect(await unreadOf(staffAToken)).toBe(2);
    expect(await unreadOf(managerAToken)).toBe(1);
  });

  it("再次标记已读后未读归零；已读时间只前进，重复调用不会把未读刷回来", async () => {
    const marked = await markRead(staffAToken, storeAId);
    expect(marked.status).toBe(200);
    expect(marked.body.data.unreadCount).toBe(0);
    expect(await unreadOf(staffAToken)).toBe(0);

    // 幂等：再标一次还是 0
    await markRead(staffAToken, storeAId);
    expect(await unreadOf(staffAToken)).toBe(0);
  });

  it("别店发的消息不会串到本店员工的未读上", async () => {
    // 先把三方基线都清干净（店长上一轮还有 1 条员工发的未读），否则测的是别的消息
    await markRead(staffAToken, storeAId);
    await markRead(managerAToken, storeAId);
    await markRead(staffBToken, storeBId);

    await send(staffBToken, storeBId, "B 店今天的盘点结果发群里", "unread-msg-0006");
    expect(await unreadOf(staffAToken)).toBe(0);
    expect(await unreadOf(staffBToken)).toBe(0); // 自己发的不算
    expect(await unreadOf(managerAToken)).toBe(0); // B 店消息与 A 店店长无关
  });
});

describe("门店群未读：边界与校验", () => {
  it("总部职能域（财务）可标记任意门店群已读：200（2026-12-21 起总部可看全部门店群并发言）", async () => {
    const res = await markRead(financeToken, storeAId);
    expect(res.status).toBe(200);
    expect(res.body.data.unreadCount).toBe(0);
  });

  it("别店员工不能标记别店已读：403（A 店员工标 B 店）", async () => {
    const res = await markRead(staffBToken, storeAId);
    expect(res.status).toBe(403);
  });

  it("入参校验：缺 storeId / 非 UUID → 400；未登录标已读 → 401", async () => {
    const missing = await request(app).post("/api/v1/chat/read").set(auth(staffAToken)).send({});
    expect(missing.status).toBe(400);

    const bad = await request(app)
      .post("/api/v1/chat/read")
      .set(auth(staffAToken))
      .send({ storeId: "not-a-uuid" });
    expect(bad.status).toBe(400);

    const anonymous = await request(app).post("/api/v1/chat/read").send({ storeId: storeAId });
    expect(anonymous.status).toBe(401);
  });
});
