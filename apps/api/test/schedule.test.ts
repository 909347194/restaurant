/**
 * 集成测试：休息安排（全员每天默认上班，只有休息需要显式安排）。
 * 覆盖：店长/厨师长/副厨师长可写（schedule:manage），经理/员工/财务/超管不行（2026-12-22 收口：超管不排班）；只能给本店在职员工排班；
 *       跨店 403；本人只能读自己的休息安排；休息粒度与时间快照；FULL/null 恢复默认上班（不落 FULL 行）；
 *       历史 FULL 行兼容但不下发；重复键/非法日期校验；操作日志 SCHEDULE_CHANGE 留痕。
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
let storeManagerAToken = "";
let headChefAToken = "";
let deputyChefAToken = "";
let managerAToken = "";
let staffAToken = "";
let staffAId = "";
let staffBId = "";
let storeManagerBToken = "";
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

async function activeEmployee(
  name: string,
  role: string,
  storeId: string | null,
): Promise<{ token: string; id: string }> {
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
    `TRUNCATE TABLE employee_schedules, operation_logs, refresh_tokens, employees,
       stores, org_closure, org_units RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query("UPDATE employees SET must_change_password = false WHERE employee_no = $1", [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeAId = await newStore("SCH_A", "排班测试A店");
  storeBId = await newStore("SCH_B", "排班测试B店");

  storeManagerAToken = (await activeEmployee("排班店长A", ROLE_CODES.STORE_MANAGER, storeAId))
    .token;
  headChefAToken = (await activeEmployee("排班厨师长A", ROLE_CODES.HEAD_CHEF, storeAId)).token;
  deputyChefAToken = (await activeEmployee("排班副厨师长A", ROLE_CODES.DEPUTY_HEAD_CHEF, storeAId))
    .token;
  managerAToken = (await activeEmployee("排班经理A", ROLE_CODES.MANAGER, storeAId)).token;
  const staffA = await activeEmployee("排班员工A", ROLE_CODES.STAFF, storeAId);
  staffAToken = staffA.token;
  staffAId = staffA.id;
  staffBId = (await activeEmployee("排班员工A2", ROLE_CODES.STAFF, storeAId)).id;
  storeManagerBToken = (await activeEmployee("排班店长B", ROLE_CODES.STORE_MANAGER, storeBId))
    .token;
  financeToken = (await activeEmployee("排班财务", ROLE_CODES.FINANCE, null)).token;
});

afterAll(async () => {
  await pool.end();
});

describe("排班：写入权限", () => {
  it("店长可批量写休息安排（休上午 + 休全天），返回在岗区间快照与修改人", async () => {
    const res = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [
          { employeeId: staffAId, workDate: "2026-12-22", shiftCode: "REST_AM" },
          { employeeId: staffBId, workDate: "2026-12-22", shiftCode: "REST_FULL", note: "调休" },
        ],
      });
    expect(res.status).toBe(200);
    const entries = res.body.data.entries as Array<Record<string, unknown>>;
    expect(entries).toHaveLength(2);
    const morning = entries.find((e) => e.employeeId === staffAId);
    expect(morning?.shiftCode).toBe("REST_AM");
    // 休上午：只上下午段（16:30–21:30）
    expect(morning?.startTime).toBe("16:30");
    expect(morning?.endTime).toBe("21:30");
    expect(morning?.updatedByName).toBe("排班店长A");
    const rest = entries.find((e) => e.employeeId === staffBId);
    expect(rest?.shiftCode).toBe("REST_FULL");
    expect(rest?.startTime).toBeNull();
    expect(rest?.note).toBe("调休");
    // 休下午：只上上午段（09:30–14:00）
    const pm = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffBId, workDate: "2026-12-26", shiftCode: "REST_PM" }],
      });
    expect(pm.status).toBe(200);
    expect(pm.body.data.entries[0].shiftCode).toBe("REST_PM");
    expect(pm.body.data.entries[0].startTime).toBe("09:30");
    expect(pm.body.data.entries[0].endTime).toBe("14:00");
  });

  it("厨师长可写；副厨师长经角色继承也可写", async () => {
    const chef = await request(app)
      .put("/api/v1/schedules")
      .set(auth(headChefAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffAId, workDate: "2026-12-23", shiftCode: "REST_AM" }],
      });
    expect(chef.status).toBe(200);

    const deputy = await request(app)
      .put("/api/v1/schedules")
      .set(auth(deputyChefAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffBId, workDate: "2026-12-23", shiftCode: "REST_PM" }],
      });
    expect(deputy.status).toBe(200);
  });

  it("经理 / 普通员工 / 财务 / 超管无排班管理权限（403）", async () => {
    for (const token of [managerAToken, staffAToken, financeToken, superToken]) {
      const res = await request(app)
        .put("/api/v1/schedules")
        .set(auth(token))
        .send({
          storeId: storeAId,
          entries: [{ employeeId: staffAId, workDate: "2026-12-24", shiftCode: "REST_FULL" }],
        });
      expect(res.status).toBe(403);
    }
  });

  it("跨店排班 403；给非本店员工排班 403；未登录 401", async () => {
    const cross = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerBToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffAId, workDate: "2026-12-24", shiftCode: "REST_FULL" }],
      });
    expect(cross.status).toBe(403);

    const outsider = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [
          {
            employeeId: "00000000-0000-4000-8000-000000000000",
            workDate: "2026-12-24",
            shiftCode: "REST_FULL",
          },
        ],
      });
    // 不存在的员工同样不在本店在职名单内 → 403
    expect(outsider.status).toBe(403);

    const anonymous = await request(app).get("/api/v1/schedules/my?from=2026-12-21&to=2026-12-27");
    expect(anonymous.status).toBe(401);
  });

  it("同一员工同一天重复提交 400；非法日期 / 超范围 400", async () => {
    const dup = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [
          { employeeId: staffAId, workDate: "2026-12-25", shiftCode: "REST_AM" },
          { employeeId: staffAId, workDate: "2026-12-25", shiftCode: "REST_FULL" },
        ],
      });
    expect(dup.status).toBe(400);

    const badDate = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffAId, workDate: "2026-02-30", shiftCode: "REST_FULL" }],
      });
    expect(badDate.status).toBe(400);

    const badRange = await request(app)
      .get("/api/v1/schedules/my?from=2026-01-01&to=2026-12-31")
      .set(auth(staffAToken));
    expect(badRange.status).toBe(400);
  });
});

describe("排班：读取与覆盖", () => {
  it("本人只能读到自己的休息安排（GET /schedules/my）", async () => {
    const res = await request(app)
      .get("/api/v1/schedules/my?from=2026-12-01&to=2026-12-31")
      .set(auth(staffAToken));
    expect(res.status).toBe(200);
    const entries = res.body.data.entries as Array<{ employeeId: string; workDate: string }>;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.employeeId === staffAId)).toBe(true);
    expect(entries.map((e) => e.workDate)).toContain("2026-12-22");
    // staffB 独有的休息安排不会出现在 staffA 的结果里（2026-12-26 只排给了 staffB；
    // 注意 2026-12-23 是厨师长排给 staffA 本人的，属于本人休息安排，应出现）
    expect(entries.map((e) => e.workDate)).toContain("2026-12-23");
    expect(entries.map((e) => e.workDate)).not.toContain("2026-12-26");
  });

  it("门店排班视图：店长拿到在职名单 + 区间内休息安排；员工 403", async () => {
    const res = await request(app)
      .get(`/api/v1/schedules/store?storeId=${storeAId}&from=2026-12-01&to=2026-12-31`)
      .set(auth(storeManagerAToken));
    expect(res.status).toBe(200);
    expect(res.body.data.storeId).toBe(storeAId);
    const ids = (res.body.data.employees as Array<{ id: string }>).map((e) => e.id);
    expect(ids).toContain(staffAId);
    expect(ids).toContain(staffBId);
    expect(res.body.data.entries.length).toBeGreaterThanOrEqual(4);

    const denied = await request(app)
      .get(`/api/v1/schedules/store?storeId=${storeAId}&from=2026-12-01&to=2026-12-31`)
      .set(auth(staffAToken));
    expect(denied.status).toBe(403);
  });

  it("同一天再次写入覆盖原休息安排；shiftCode=null 或 FULL 都恢复默认上班并删除休息行", async () => {
    const overwrite = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffAId, workDate: "2026-12-22", shiftCode: "REST_PM" }],
      });
    expect(overwrite.status).toBe(200);
    expect(overwrite.body.data.entries).toHaveLength(1);
    expect(overwrite.body.data.entries[0].shiftCode).toBe("REST_PM");
    expect(overwrite.body.data.entries[0].startTime).toBe("09:30");
    expect(overwrite.body.data.entries[0].endTime).toBe("14:00");

    const rows = await pool.query(
      "SELECT shift_code FROM employee_schedules WHERE employee_id = $1 AND work_date = $2",
      [staffAId, "2026-12-22"],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].shift_code).toBe("REST_PM");

    const clear = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffAId, workDate: "2026-12-22", shiftCode: null }],
      });
    expect(clear.status).toBe(200);
    expect(clear.body.data.entries).toHaveLength(0);
    const after = await pool.query(
      "SELECT 1 FROM employee_schedules WHERE employee_id = $1 AND work_date = $2",
      [staffAId, "2026-12-22"],
    );
    expect(after.rows).toHaveLength(0);

    // FULL 等价于「恢复默认上班」：不落 FULL 行
    const restore = await request(app)
      .put("/api/v1/schedules")
      .set(auth(storeManagerAToken))
      .send({
        storeId: storeAId,
        entries: [{ employeeId: staffBId, workDate: "2026-12-26", shiftCode: "FULL" }],
      });
    expect(restore.status).toBe(200);
    expect(restore.body.data.entries).toHaveLength(0);
    const afterFull = await pool.query(
      "SELECT 1 FROM employee_schedules WHERE employee_id = $1 AND work_date = $2",
      [staffBId, "2026-12-26"],
    );
    expect(afterFull.rows).toHaveLength(0);
  });

  it("历史 FULL 行按默认上班兼容，不在读接口下发", async () => {
    await pool.query(
      `INSERT INTO employee_schedules (store_id, employee_id, work_date, shift_code, start_time, end_time)
       VALUES ($1, $2, '2026-12-27', 'FULL', '09:30', '21:30')`,
      [storeAId, staffAId],
    );
    const mine = await request(app)
      .get("/api/v1/schedules/my?from=2026-12-27&to=2026-12-27")
      .set(auth(staffAToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data.entries).toHaveLength(0);
  });

  it("排班写入登记操作日志 SCHEDULE_CHANGE", async () => {
    const logs = await pool.query(
      "SELECT store_id, action, target_type FROM operation_logs WHERE action = 'SCHEDULE_CHANGE' AND store_id = $1",
      [storeAId],
    );
    expect(logs.rows.length).toBeGreaterThan(0);
    expect(logs.rows[0].target_type).toBe("SCHEDULE");
  });
});
