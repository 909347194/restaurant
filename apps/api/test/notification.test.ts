/**
 * 集成测试：站内通知 + 设备推送令牌（M9 通知触达 v1）。
 * 覆盖：本人通知列表/未读数/单条已读/全部已读（不能看/改他人通知）；
 *       设备令牌注册幂等、同 token 换人归属、注销只删自己的；
 *       四个业务触发点：排班变动（只通知被改动人，未变不打扰，操作者本人不通知）、
 *       补卡、复核、公告发布（立即生效才通知，定时公告不补推，发布人自己不通知）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上；测试环境 EXPO 推送关闭，不会发网络请求。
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
let staffAId = "";
let staffBId = "";
let staffBToken = "";
let managerBToken = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post("/api/v1/auth/login").send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}

async function activeEmployee(
  name: string,
  role: string,
  storeId: string | null,
): Promise<{ token: string; id: string }> {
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
  const id = created.body.data.id as string;
  const employeeNo = created.body.data.employeeNo as string;
  const first = await login(employeeNo, "Init@123456");
  const changed = await request(app)
    .post("/api/v1/auth/change-password")
    .set(auth(first))
    .send({ oldPassword: "Init@123456", newPassword: "Active@123456" });
  expect(changed.status).toBe(200);
  return { token: await login(employeeNo, "Active@123456"), id };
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

/** 我的通知列表 */
async function listMine(token: string): Promise<{ items: Array<Record<string, unknown>>; unreadCount: number }> {
  const res = await request(app).get("/api/v1/notifications").set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE notifications, device_tokens, announcement_reads, announcements,
       attendance_records, employee_schedules, operation_logs, refresh_tokens, employees,
       stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("NTF_A", "通知测试A店");
  storeBId = await newStore("NTF_B", "通知测试B店");

  managerAToken = (await activeEmployee("通知店长A", ROLE_CODES.STORE_MANAGER, storeAId)).token;
  const staffA = await activeEmployee("通知员工A", ROLE_CODES.STAFF, storeAId);
  staffAToken = staffA.token;
  staffAId = staffA.id;
  const staffB = await activeEmployee("通知员工B", ROLE_CODES.STAFF, storeBId);
  staffBToken = staffB.token;
  staffBId = staffB.id;
  managerBToken = (await activeEmployee("通知店长B", ROLE_CODES.STORE_MANAGER, storeBId)).token;
});

afterAll(async () => {
  await pool.end();
});

describe("设备推送令牌", () => {
  it("登录即可注册；同 token 重复注册幂等；同 token 换人注册归属转到新人", async () => {
    const reg1 = await request(app)
      .post("/api/v1/notifications/device-tokens")
      .set(auth(staffAToken))
      .send({ token: "ExponentPushToken[token-one]", platform: "ios" });
    expect(reg1.status).toBe(200);
    const regAgain = await request(app)
      .post("/api/v1/notifications/device-tokens")
      .set(auth(staffAToken))
      .send({ token: "ExponentPushToken[token-one]", platform: "ios" });
    expect(regAgain.status).toBe(200);

    let rows = await pool.query("SELECT employee_id, platform FROM device_tokens WHERE token = $1", [
      "ExponentPushToken[token-one]",
    ]);
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].employee_id).toBe(staffAId);

    // 同一台设备换 staffB 登录并注册 → 归属转给 staffB
    await request(app)
      .post("/api/v1/notifications/device-tokens")
      .set(auth(staffBToken))
      .send({ token: "ExponentPushToken[token-one]", platform: "android" });
    rows = await pool.query("SELECT employee_id, platform FROM device_tokens WHERE token = $1", [
      "ExponentPushToken[token-one]",
    ]);
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].employee_id).toBe(staffBId);
    expect(rows.rows[0].platform).toBe("android");
  });

  it("注销只删自己名下令牌：员工 A 注销不了员工 B 名下的 token", async () => {
    await request(app)
      .post("/api/v1/notifications/device-tokens")
      .set(auth(staffBToken))
      .send({ token: "ExponentPushToken[token-b]", platform: "ios" });
    expect(
      (
        await request(app)
          .delete("/api/v1/notifications/device-tokens")
          .set(auth(staffBToken))
          .send({ token: "ExponentPushToken[token-b]" })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .delete("/api/v1/notifications/device-tokens")
          .set(auth(staffBToken))
          .send({ token: "ExponentPushToken[token-b]" })
      ).status,
    ).toBe(200); // 幂等
    const rows = await pool.query("SELECT 1 FROM device_tokens WHERE token = $1", [
      "ExponentPushToken[token-b]",
    ]);
    expect(rows.rowCount).toBe(0);

    // 未登录不能注册 / 注销
    expect(
      (
        await request(app)
          .post("/api/v1/notifications/device-tokens")
          .send({ token: "ExponentPushToken[x]", platform: "ios" })
      ).status,
    ).toBe(401);
    // 非法 token 长度 → 400
    expect(
      (
        await request(app)
          .post("/api/v1/notifications/device-tokens")
          .set(auth(staffAToken))
          .send({ token: "short", platform: "ios" })
      ).status,
    ).toBe(400);
  });
});

describe("业务触发与站内通知读写", () => {
  it("初始：员工 A 无通知、未读数 0", async () => {
    const data = await listMine(staffAToken);
    expect(data.items).toHaveLength(0);
    expect(data.unreadCount).toBe(0);
  });

  it("排班变动：只通知休息安排真的变了的员工；重复保存未变不重复通知；操作者给自己排班不通知自己", async () => {
    const save = await request(app)
      .put("/api/v1/schedules")
      .set(auth(managerAToken))
      .send({
        storeId: storeAId,
        entries: [
          { employeeId: staffAId, workDate: "2026-12-22", shiftCode: "REST_AM" },
          { employeeId: staffAId, workDate: "2026-12-23", shiftCode: "REST_FULL", note: "调休" },
        ],
      });
    expect(save.status).toBe(200);

    let data = await listMine(staffAToken);
    expect(data.items).toHaveLength(1);
    expect(data.items[0].type).toBe("SCHEDULE_CHANGED");
    expect(data.items[0].title).toBe("排班有变动");
    expect(String(data.items[0].body)).toContain("12-22、12-23");
    expect((data.items[0].data as Record<string, unknown>).route).toBe("/schedule");
    expect(data.unreadCount).toBe(1);

    // 原样再保存一次（内容没变）→ 不重复通知
    const again = await request(app)
      .put("/api/v1/schedules")
      .set(auth(managerAToken))
      .send({
        storeId: storeAId,
        entries: [
          { employeeId: staffAId, workDate: "2026-12-22", shiftCode: "REST_AM" },
          { employeeId: staffAId, workDate: "2026-12-23", shiftCode: "REST_FULL", note: "调休" },
        ],
      });
    expect(again.status).toBe(200);
    data = await listMine(staffAToken);
    expect(data.items).toHaveLength(1);

    // 只改 12-22 为休下午 → 新通知正文只含 12-22
    await request(app)
      .put("/api/v1/schedules")
      .set(auth(managerAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffAId, workDate: "2026-12-22", shiftCode: "REST_PM" }],
      });
    data = await listMine(staffAToken);
    expect(data.items).toHaveLength(2);
    expect(String(data.items[0].body)).toContain("12-22");
    expect(String(data.items[0].body)).not.toContain("12-23");

    // 操作者给自己排休 → 操作者本人不收到通知
    const self = await activeEmployee("通知自排店长", ROLE_CODES.STORE_MANAGER, storeBId);
    const selfSave = await request(app)
      .put("/api/v1/schedules")
      .set(auth(self.token))
      .send({
        storeId: storeBId,
        entries: [{ employeeId: self.id, workDate: "2026-12-22", shiftCode: "REST_FULL" }],
      });
    expect(selfSave.status).toBe(200);
    expect((await listMine(self.token)).items).toHaveLength(0);
  });

  it("补卡：店长给员工补卡 → 员工收到 ATTENDANCE_PATCHED；店长给自己补卡不通知自己", async () => {
    const patch = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: "2026-12-21",
        clockInAt: "2026-12-21T09:30:00+08:00",
        reason: "忘记打卡",
      });
    expect(patch.status).toBe(201);

    const data = await listMine(staffAToken);
    expect(data.items).toHaveLength(3);
    const latest = data.items[0] as Record<string, unknown>;
    expect(latest.type).toBe("ATTENDANCE_PATCHED");
    expect(latest.title).toBe("考勤补卡已完成");
    expect(String(latest.body)).toContain("2026-12-21");
    expect(String(latest.body)).toContain("通知店长A");
    expect((latest.data as Record<string, unknown>).route).toBe("/attendance");

    // 店长给自己补卡 → 不通知自己
    const managerIdRes = await pool.query(
      "SELECT id FROM employees WHERE name = $1 AND store_id = $2",
      ["通知店长A", storeAId],
    );
    const managerSelf = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: managerIdRes.rows[0].id,
        workDate: "2026-12-21",
        clockInAt: "2026-12-21T09:30:00+08:00",
        reason: "自己补卡",
      });
    expect(managerSelf.status).toBe(201);
    expect((await listMine(managerAToken)).items).toHaveLength(0);
  });

  it("复核：店长复核异常记录 → 员工收到 ATTENDANCE_REVIEWED；幂等重复复核不重复通知", async () => {
    const recordId = (
      await pool.query(
        "SELECT id FROM attendance_records WHERE employee_id = $1 AND work_date = $2",
        [staffAId, "2026-12-21"],
      )
    ).rows[0].id as string;
    const review = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(managerAToken))
      .send({ recordId });
    expect(review.status).toBe(200);

    let data = await listMine(staffAToken);
    expect(data.items[0].type).toBe("ATTENDANCE_REVIEWED");
    expect(String(data.items[0].body)).toContain("2026-12-21");
    const count = data.items.length;
    expect(count).toBe(4);

    // 再点一次复核（已复核幂等返回）→ 不产生新通知
    const again = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(managerAToken))
      .send({ recordId });
    expect(again.status).toBe(200);
    data = await listMine(staffAToken);
    expect(data.items).toHaveLength(count);
  });

  it("公告发布：立即生效才通知可见门店员工，发布人自己不通知；B 店员工不受 A 店公告影响；定时公告不补推", async () => {
    const now = Date.now();
    const published = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "今晚停电检修",
        body: "21:00 起停电 30 分钟，请提前准备。",
        scopeType: "STORES",
        storeIds: [storeAId],
        startAt: new Date(now - 60_000).toISOString(),
        endAt: new Date(now + 3_600_000).toISOString(),
      });
    expect(published.status).toBe(201);

    const dataA = await listMine(staffAToken);
    expect(dataA.items[0].type).toBe("ANNOUNCEMENT_PUBLISHED");
    expect(dataA.items[0].title).toBe("新公告");
    expect(dataA.items[0].body).toBe("今晚停电检修");
    expect((dataA.items[0].data as Record<string, unknown>).route).toBe("/announcements");
    expect((dataA.items[0].data as Record<string, unknown>).announcementId).toBe(
      published.body.data.id,
    );

    // B 店员工（不在可见范围）没有收到
    expect((await listMine(staffBToken)).items.filter((n) => n.type === "ANNOUNCEMENT_PUBLISHED")).toHaveLength(
      0,
    );
    // 发布人（超管）自己也没收到
    expect((await listMine(superToken)).items.filter((n) => n.type === "ANNOUNCEMENT_PUBLISHED")).toHaveLength(
      0,
    );

    // 定时公告（未来开始）→ 发布时不推
    const future = new Date(now + 86_400_000).toISOString();
    const scheduled = await request(app)
      .post("/api/v1/announcements")
      .set(auth(superToken))
      .send({
        title: "元旦排班预告",
        body: "明天生效",
        scopeType: "ALL",
        startAt: future,
        endAt: new Date(now + 2 * 86_400_000).toISOString(),
      });
    expect(scheduled.status).toBe(201);
    const afterScheduled = await listMine(staffAToken);
    expect(afterScheduled.items.filter((n) => n.title === "新公告")).toHaveLength(1);
  });

  it("单条已读 / 全部已读：未读数正确递减，标已读幂等；不能标他人通知；看不到他人通知", async () => {
    const before = await listMine(staffAToken);
    expect(before.unreadCount).toBe(before.items.length);
    const firstId = before.items[0].id as string;

    // 员工 B 去标员工 A 的通知 → 404（不泄露存在性）
    const foreign = await request(app)
      .post(`/api/v1/notifications/${firstId}/read`)
      .set(auth(staffBToken));
    expect(foreign.status).toBe(404);

    const read = await request(app)
      .post(`/api/v1/notifications/${firstId}/read`)
      .set(auth(staffAToken));
    expect(read.status).toBe(200);
    expect(read.body.data.readAt).toBeTruthy();

    // 幂等：再标一次 readAt 不变
    const again = await request(app)
      .post(`/api/v1/notifications/${firstId}/read`)
      .set(auth(staffAToken));
    expect(again.status).toBe(200);
    expect(again.body.data.readAt).toBe(read.body.data.readAt);

    const afterOne = await listMine(staffAToken);
    expect(afterOne.unreadCount).toBe(before.unreadCount - 1);

    const unread = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set(auth(staffAToken));
    expect(unread.status).toBe(200);
    expect(unread.body.data.count).toBe(before.unreadCount - 1);

    const all = await request(app)
      .post("/api/v1/notifications/read-all")
      .set(auth(staffAToken));
    expect(all.status).toBe(200);
    expect(all.body.data.updated).toBe(before.unreadCount - 1);
    const afterAll = await listMine(staffAToken);
    expect(afterAll.unreadCount).toBe(0);
    expect(afterAll.items.every((n) => n.readAt !== null)).toBe(true);
  });
});
