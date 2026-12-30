/**
 * 集成测试：考勤打卡（标准版）。
 * 覆盖：围栏 100m 判定（可在**任意门店**打卡：借调员工在支援门店打卡归属该店）；
 *       店外拒绝、门店未配置坐标不校验但距离为 null；
 *       防重复打卡（重复上班卡 409、重复下班卡 409、没上班卡就打下班卡 400）；
 *       按排班的迟到/早退/缺卡判定；未排班打卡与休全天打卡的留痕状态；
 *       本人视角隔离（只能读自己的记录）、总部账号无门店不可打卡、未登录 401。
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
/** 门店坐标（武汉某点）与店内 / 店外打卡点 */
const STORE_LAT = 30.5928;
const STORE_LNG = 114.3055;
const INSIDE = { latitude: 30.5929, longitude: 114.3056, accuracy: 25 };
const OUTSIDE = { latitude: 30.62, longitude: 114.34, accuracy: 30 };

let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let staffAToken = "";
let staffAId = "";
let staffBToken = "";
let staffBId = "";
let financeToken = "";

/** 门店时区的今天（与服务端口径一致） */
function storeToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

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

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE attendance_records, employee_schedules, operation_logs, refresh_tokens,
       employees, stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("ATT_A", "考勤测试A店");
  storeBId = await newStore("ATT_B", "考勤测试B店");

  // A 店配置围栏坐标（无坐标时不做距离校验，B 店保持未配置，用于覆盖该分支）
  const patched = await request(app)
    .patch(`/api/v1/store/stores/${storeAId}`)
    .set(auth(superToken))
    .send({ latitude: STORE_LAT, longitude: STORE_LNG });
  expect(patched.status).toBe(200);
  expect(patched.body.data.latitude).toBeCloseTo(STORE_LAT, 4);

  const staffA = await activeEmployee("考勤员工A", ROLE_CODES.STAFF, storeAId);
  staffAToken = staffA.token;
  staffAId = staffA.id;
  const staffB = await activeEmployee("考勤员工B", ROLE_CODES.STAFF, storeAId);
  staffBToken = staffB.token;
  staffBId = staffB.id;
  financeToken = (await activeEmployee("考勤财务", ROLE_CODES.FINANCE, null)).token;
});

afterAll(async () => {
  await pool.end();
});

describe("考勤打卡：围栏与防重复", () => {
  it("今日概览：未打卡时 nextAction=CLOCK_IN，返回门店与围栏配置", async () => {
    const res = await request(app).get("/api/v1/attendance/me/today").set(auth(staffAToken));
    expect(res.status).toBe(200);
    expect(res.body.data.nextAction).toBe("CLOCK_IN");
    expect(res.body.data.record).toBeNull();
    expect(res.body.data.geofenceConfigured).toBe(true);
    expect(res.body.data.homeStore.id).toBe(storeAId);
    expect(res.body.data.geofenceRadiusM).toBe(100);
  });

  it("店外打卡 400（文案带实际距离）；店内打卡 201 并记录距离", async () => {
    const outside = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffAToken))
      .send(OUTSIDE);
    expect(outside.status).toBe(400);
    expect(String(outside.body.message)).toContain("米");

    const inside = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffAToken))
      .send(INSIDE);
    expect(inside.status).toBe(201);
    expect(inside.body.data.clockInAt).toBeTruthy();
    expect(inside.body.data.clockInDistance).toBeGreaterThanOrEqual(0);
    expect(inside.body.data.clockInDistance).toBeLessThan(100);

    const today = await request(app).get("/api/v1/attendance/me/today").set(auth(staffAToken));
    expect(today.body.data.nextAction).toBe("CLOCK_OUT");
  });

  it("重复上班卡 409；重复下班卡 409；签退成功后再查为 DONE", async () => {
    const again = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffAToken))
      .send(INSIDE);
    expect(again.status).toBe(409);

    const out = await request(app)
      .post("/api/v1/attendance/clock-out")
      .set(auth(staffAToken))
      .send(INSIDE);
    expect(out.status).toBe(200);
    expect(out.body.data.clockOutAt).toBeTruthy();

    const twice = await request(app)
      .post("/api/v1/attendance/clock-out")
      .set(auth(staffAToken))
      .send(INSIDE);
    expect(twice.status).toBe(409);

    const today = await request(app).get("/api/v1/attendance/me/today").set(auth(staffAToken));
    expect(today.body.data.nextAction).toBe("DONE");
  });

  it("并发双击打卡：上班只成功一条，另一条返回 409 而不是 500", async () => {
    const staff = await activeEmployee("考勤并发员工", ROLE_CODES.STAFF, storeAId);
    const [first, second] = await Promise.all([
      request(app).post("/api/v1/attendance/clock-in").set(auth(staff.token)).send(INSIDE),
      request(app).post("/api/v1/attendance/clock-in").set(auth(staff.token)).send(INSIDE),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const loser = first.status === 409 ? first : second;
    expect(String(loser.body.message)).toContain("已经打过上班卡");

    const [out1, out2] = await Promise.all([
      request(app).post("/api/v1/attendance/clock-out").set(auth(staff.token)).send(INSIDE),
      request(app).post("/api/v1/attendance/clock-out").set(auth(staff.token)).send(INSIDE),
    ]);
    expect([out1.status, out2.status].sort()).toEqual([200, 409]);
  });

  it("没有上班卡就打下班卡 400", async () => {
    const res = await request(app)
      .post("/api/v1/attendance/clock-out")
      .set(auth(staffBToken))
      .send(INSIDE);
    expect(res.status).toBe(400);
  });

  it("门店未配置坐标：允许打卡但距离为 null（不谎报 0 米）", async () => {
    const staffB = await activeEmployee("考勤员工B2", ROLE_CODES.STAFF, storeBId);
    const res = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffB.token))
      .send(OUTSIDE);
    expect(res.status).toBe(201);
    expect(res.body.data.clockInDistance).toBeNull();
  });

  it("借调员工可在支援门店打卡，记录归属该门店（不限所属门店）", async () => {
    // 属于 B 店（未配置坐标）的员工，走到 A 店门口打卡
    const borrowed = await activeEmployee("借调员工", ROLE_CODES.STAFF, storeBId);
    const res = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(borrowed.token))
      .send(INSIDE);
    expect(res.status).toBe(201);
    expect(res.body.data.storeId).toBe(storeAId);
    expect(res.body.data.storeName).toBe("考勤测试A店");
    expect(res.body.data.clockInDistance).toBeLessThan(100);

    const today = await request(app).get("/api/v1/attendance/me/today").set(auth(borrowed.token));
    expect(today.body.data.store.id).toBe(storeAId);
    expect(today.body.data.homeStore.id).toBe(storeBId);
  });

  it("未绑定门店的账号：在店内可打卡（归属该店），在店外 400", async () => {
    const inside = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(financeToken))
      .send(INSIDE);
    expect(inside.status).toBe(201);
    expect(inside.body.data.storeId).toBe(storeAId);

    // 换一个没打过卡的同身份账号，站在店外（无所属门店可兜底判定）
    const hq2 = await activeEmployee("考勤总部2", ROLE_CODES.FINANCE, null);
    const outside = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(hq2.token))
      .send(OUTSIDE);
    expect(outside.status).toBe(400);

    const anonymous = await request(app).post("/api/v1/attendance/clock-in").send(INSIDE);
    expect(anonymous.status).toBe(401);
  });
});

describe("考勤打卡：按排班判定", () => {
  it("当天没有休息安排 → 默认全天上班，09:30 后打卡判迟到并写入默认排班快照", async () => {
    const res = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffBToken))
      .send(INSIDE);
    expect(res.status).toBe(201);
    expect(res.body.data.scheduleShiftCode).toBe("FULL");
    expect(res.body.data.scheduleStartTime).toBe("09:30");
    expect(res.body.data.scheduleEndTime).toBe("21:30");
    expect(["LATE", "LATE_EARLY_LEAVE"]).toContain(res.body.data.status);
    expect(res.body.data.lateMinutes).toBeGreaterThan(0);
  });

  it("排班休全天 → 状态 REST_DAY", async () => {
    const today = storeToday();
    await pool.query(
      `INSERT INTO employee_schedules (store_id, employee_id, work_date, shift_code)
       VALUES ($1, $2, $3, 'REST_FULL')`,
      [storeAId, staffAId, today],
    );
    // 先清掉上一组用例留下的今天记录，模拟"当天才排休"
    await pool.query("DELETE FROM attendance_records WHERE employee_id = $1 AND work_date = $2", [
      staffAId,
      today,
    ]);
    const res = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffAToken))
      .send(INSIDE);
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("REST_DAY");
    expect(res.body.data.scheduleShiftCode).toBe("REST_FULL");
  });

  it("班次已开始（00:00 起）→ 迟到，迟到分钟数 > 0", async () => {
    const today = storeToday();
    await pool.query("DELETE FROM attendance_records WHERE employee_id = $1 AND work_date = $2", [
      staffAId,
      today,
    ]);
    await pool.query(
      `UPDATE employee_schedules
         SET shift_code = 'FULL', start_time = '00:00', end_time = '23:59'
       WHERE employee_id = $1 AND work_date = $2`,
      [staffAId, today],
    );
    const res = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffAToken))
      .send(INSIDE);
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("LATE");
    expect(res.body.data.lateMinutes).toBeGreaterThan(0);
    expect(res.body.data.scheduleStartTime).toBe("00:00");
  });
});

describe("考勤记录：本人视角", () => {
  it("本人只能读到自己的记录；区间参数非法 400", async () => {
    const today = storeToday();
    const mine = await request(app)
      .get(`/api/v1/attendance/me/records?from=${today}&to=${today}`)
      .set(auth(staffAToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data.entries.length).toBe(1);
    expect(mine.body.data.entries[0].employeeId).toBe(staffAId);

    const others = await request(app)
      .get(`/api/v1/attendance/me/records?from=${today}&to=${today}`)
      .set(auth(staffBToken));
    expect(others.status).toBe(200);
    expect(
      others.body.data.entries.every((e: { employeeId: string }) => e.employeeId === staffBId),
    ).toBe(true);

    const badRange = await request(app)
      .get("/api/v1/attendance/me/records?from=2026-01-01&to=2026-12-31")
      .set(auth(staffAToken));
    expect(badRange.status).toBe(400);
  });

  it("只有上班卡且班次已结束 → 读取时推导 MISSING（不靠定时任务改库）", async () => {
    const today = storeToday();
    const staffC = await activeEmployee("考勤员工C", ROLE_CODES.STAFF, storeAId);
    // 班次 00:00–00:01 已过：只打了上班卡，下班卡缺失 → 缺卡
    await pool.query(
      `INSERT INTO employee_schedules (store_id, employee_id, work_date, shift_code, start_time, end_time)
       VALUES ($1, $2, $3, 'FULL', '00:00', '00:01')`,
      [storeAId, staffC.id, today],
    );
    const clocked = await request(app)
      .post("/api/v1/attendance/clock-in")
      .set(auth(staffC.token))
      .send(INSIDE);
    expect(clocked.status).toBe(201);
    expect(clocked.body.data.clockOutAt).toBeNull();

    const res = await request(app)
      .get(`/api/v1/attendance/me/records?from=${today}&to=${today}`)
      .set(auth(staffC.token));
    expect(res.status).toBe(200);
    expect(res.body.data.entries[0].status).toBe("MISSING");
    // 库里仍保留下班前的事实状态（推导只发生在读取时，不改历史行）
    const rows = await pool.query(
      "SELECT status FROM attendance_records WHERE employee_id = $1 AND work_date = $2",
      [staffC.id, today],
    );
    expect(rows.rows[0].status).toBe("LATE");
  });
});
