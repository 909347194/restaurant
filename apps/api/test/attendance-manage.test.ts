/**
 * 集成测试：考勤管理视角接口 —— 看板、工时汇总（attendance:read）、补卡、复核（attendance:manage）。
 * 跑在真实 PostgreSQL 测试库（restaurant_test）上。
 *
 * 覆盖口径（2026-12-30 全员默认上班 + 2026-12-22 考勤管理层口径）：考勤由门店管理，管理端按职能负责但总部当前尚无该职能角色（未来「总部-人事」）——
 * - 读 attendance:read、写 attendance:manage 两枚码都只授门店管理层（店长 / 经理 / 厨师长，副厨师长继承），
 *   读接口只认 read、写接口只认 manage（与 stock:purchase:read/write 同口径，正交：单独收回 manage 即「只看不写」）；
 * - 店员 / 超管 / 财务（无考勤权限）读 / 写均 403；店长只能管自己店（跨店 403）；
 * - 补卡：整天没记录补上班卡（可同补下班卡）/ 已有上班卡只能补下班卡 / 已有完整卡 409 /
 *         原因必填 / 时间必须落在当天 / 不能晚于当前 / 不能补未来日期 / 下班卡须晚于上班卡；
 *         补卡后按排班快照重算迟到早退（LATE_EARLY_LEAVE）、来源 MANUAL、留痕（补卡人/原因）、清旧复核；
 * - 复核：异常记录（NOT_SCHEDULED / REST_DAY / MISSING / 未做距离校验）可复核且幂等；
 *         正常打卡记录 400 无需复核；写操作日志；
 * - 看板：在职员工从入职日起每天默认全天上班（09:30–21:30），只有休息行覆盖默认；
 *         默认上班/半天休无记录且班次已结束 → MISSING；休息行按休息班次展示；
 *         未来安排（如明天休上午）status=null，不预判缺卡；
 * - 汇总：应出勤 / 实出勤 / 迟到早退次数与分钟 / 缺卡 / 休息日 / 工时（只算上下班卡齐全的天），未排班为历史兼容字段。
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PERMISSIONS, ROLE_CODES } from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { pool } from "../src/infra/db/client.js";
import { seedHq, seedSuperAdmin } from "../src/infra/db/seed.js";

const app = createApp();
const SUPER_PASSWORD = "Admin@123456";
const STORE_LAT = 30.5928;
const STORE_LNG = 114.3055;
const INSIDE = { latitude: 30.5929, longitude: 114.3056, accuracy: 25 };

let superToken = "";
let hqId = "";
let storeAId = "";
let storeBId = "";
let managerAToken = "";
let managerBToken = "";
let staffAToken = "";
let staffAId = "";
let staffA2Id = "";
let staffCId = "";
let staffPunchToken = "";
let staffPunchId = "";
let staffPunchEmployeeNo = "";
let managerAEmployeeNo = "";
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

/** 相对今天偏移 N 天的 YYYY-MM-DD（纯日历日加减，用 UTC 正午避免跨日） */
function dayOffset(offset: number): string {
  const base = new Date(`${storeToday()}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + offset);
  return base.toISOString().slice(0, 10);
}

/** 某天某时刻的 ISO 串（Asia/Shanghai，固定 +08:00） */
function at(workDate: string, hhmm: string): string {
  return new Date(`${workDate}T${hhmm}:00+08:00`).toISOString();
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
): Promise<{ token: string; id: string; employeeNo: string }> {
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
  return { token: await login(employeeNo, "Active@123456"), id, employeeNo };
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

// 排班（schedule:manage）2026-12-22 起只授店长 / 厨师长（副厨师长继承），超管不再持有 → 用 A 店店长来排
// 2026-12-30 起全员默认上班：这里只写休息安排（FULL 会清除休息行、恢复默认上班）
async function putSchedules(
  entries: { employeeId: string; workDate: string; shiftCode: string }[],
  token = managerAToken,
): Promise<void> {
  const res = await request(app)
    .put("/api/v1/schedules")
    .set(auth(token))
    .send({ storeId: storeAId, entries });
  expect(res.status).toBe(200);
}

/** 某员工在区间内的看板行 */
async function boardRows(
  token: string,
  storeId: string,
  from: string,
  to: string,
  employeeId: string,
): Promise<Record<string, unknown>[]> {
  const res = await request(app)
    .get(`/api/v1/attendance/manage/board?storeId=${storeId}&from=${from}&to=${to}`)
    .set(auth(token));
  expect(res.status).toBe(200);
  return (res.body.data.rows as Record<string, unknown>[]).filter(
    (row) => row.employeeId === employeeId,
  );
}

async function summaryItem(
  token: string,
  storeId: string,
  from: string,
  to: string,
  employeeId: string,
): Promise<Record<string, number | string>> {
  const res = await request(app)
    .get(`/api/v1/attendance/manage/summary?storeId=${storeId}&from=${from}&to=${to}`)
    .set(auth(token));
  expect(res.status).toBe(200);
  const items = res.body.data.items as Record<string, number | string>[];
  const found = items.find((item) => item.employeeId === employeeId);
  if (!found) throw new Error("summary 中找不到该员工");
  return found;
}

let d1 = ""; // 昨天
let d2 = ""; // 前天
let d3 = ""; // 大前天
let dNext = ""; // 明天
let today = "";

beforeAll(async () => {
  today = storeToday();
  d1 = dayOffset(-1);
  d2 = dayOffset(-2);
  d3 = dayOffset(-3);
  dNext = dayOffset(1);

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

  storeAId = await newStore("AM_A", "考勤管理A店");
  storeBId = await newStore("AM_B", "考勤管理B店");
  const patched = await request(app)
    .patch(`/api/v1/store/stores/${storeAId}`)
    .set(auth(superToken))
    .send({ latitude: STORE_LAT, longitude: STORE_LNG });
  expect(patched.status).toBe(200);

  financeToken = (await activeEmployee("考勤财务", ROLE_CODES.FINANCE, null)).token;
  const managerA = await activeEmployee("考勤店长A", ROLE_CODES.STORE_MANAGER, storeAId);
  managerAToken = managerA.token;
  managerAEmployeeNo = managerA.employeeNo;
  managerBToken = (await activeEmployee("考勤店长B", ROLE_CODES.STORE_MANAGER, storeBId)).token;
  const staffA = await activeEmployee("考勤员工甲", ROLE_CODES.STAFF, storeAId);
  staffAToken = staffA.token;
  staffAId = staffA.id;
  staffA2Id = (await activeEmployee("考勤员工乙", ROLE_CODES.STAFF, storeAId)).id;
  staffCId = (await activeEmployee("考勤员工丙", ROLE_CODES.STAFF, storeBId)).id;
  const staffPunch = await activeEmployee("考勤员工丁", ROLE_CODES.STAFF, storeAId);
  staffPunchToken = staffPunch.token;
  staffPunchId = staffPunch.id;
  staffPunchEmployeeNo = staffPunch.employeeNo;
});

afterAll(async () => {
  await pool.end();
});

describe("考勤管理端：权限与数据范围", () => {
  it("未登录 401；店员没有考勤权限（读 / 写都 403）", async () => {
    const anon = await request(app).get(
      `/api/v1/attendance/manage/board?storeId=${storeAId}&from=${d3}&to=${today}`,
    );
    expect(anon.status).toBe(401);

    const asStaff = await request(app)
      .get(`/api/v1/attendance/manage/board?storeId=${storeAId}&from=${d3}&to=${today}`)
      .set(auth(staffAToken));
    expect(asStaff.status).toBe(403);

    const asStaffPatch = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(staffAToken))
      .send({ employeeId: staffAId, workDate: d1, clockInAt: at(d1, "09:30"), reason: "越权补卡" });
    expect(asStaffPatch.status).toBe(403);
  });

  it("考勤按职能归门店：总部职能域（超管 / 财务）当前无考勤职能，读 / 写都 403", async () => {
    for (const token of [superToken, financeToken]) {
      for (const url of ["board", "summary"]) {
        const read = await request(app)
          .get(`/api/v1/attendance/manage/${url}?storeId=${storeAId}&from=${d3}&to=${today}`)
          .set(auth(token));
        expect(read.status).toBe(403);
      }
      const patch = await request(app)
        .post("/api/v1/attendance/manage/patch")
        .set(auth(token))
        .send({
          employeeId: staffAId,
          workDate: d1,
          clockInAt: at(d1, "09:30"),
          reason: "总部无考勤职能越权补卡",
        });
      expect(patch.status).toBe(403);
      const review = await request(app)
        .post("/api/v1/attendance/manage/review")
        .set(auth(token))
        .send({ recordId: "00000000-0000-4000-8000-000000000000" });
      expect(review.status).toBe(403);
    }
  });

  it("店长只能看自己店：A 店店长查 B 店 403", async () => {
    const cross = await request(app)
      .get(`/api/v1/attendance/manage/board?storeId=${storeBId}&from=${d3}&to=${today}`)
      .set(auth(managerAToken));
    expect(cross.status).toBe(403);

    const crossSummary = await request(app)
      .get(`/api/v1/attendance/manage/summary?storeId=${storeBId}&from=${d3}&to=${today}`)
      .set(auth(managerAToken));
    expect(crossSummary.status).toBe(403);
  });

  it("读 / 写两码正交：收回经理的 attendance:manage 后仍可读看板 / 汇总，但补卡 / 复核 403（只看不写）", async () => {
    const readOnlyManager = await activeEmployee("考勤只看经理", ROLE_CODES.MANAGER, storeAId);
    const revoked = await request(app)
      .put(`/api/v1/employees/${readOnlyManager.id}/permissions`)
      .set(auth(superToken))
      .send({ grants: [], revokes: [PERMISSIONS.ATTENDANCE_MANAGE] });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    const board = await request(app)
      .get(`/api/v1/attendance/manage/board?storeId=${storeAId}&from=${d3}&to=${today}`)
      .set(auth(readOnlyManager.token));
    expect(board.status).toBe(200);
    const summary = await request(app)
      .get(`/api/v1/attendance/manage/summary?storeId=${storeAId}&from=${d3}&to=${today}`)
      .set(auth(readOnlyManager.token));
    expect(summary.status).toBe(200);

    const patch = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(readOnlyManager.token))
      .send({ employeeId: staffAId, workDate: d1, clockInAt: at(d1, "09:30"), reason: "只看不写补卡" });
    expect(patch.status).toBe(403);
    const review = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(readOnlyManager.token))
      .send({ recordId: "00000000-0000-4000-8000-000000000000" });
    expect(review.status).toBe(403);
  });

  it("经理 / 厨师长 / 副厨师长可管本店考勤（跨店 403）", async () => {
    const managerA = await activeEmployee("考勤经理A", ROLE_CODES.MANAGER, storeAId);
    const chefA = await activeEmployee("考勤厨师长A", ROLE_CODES.HEAD_CHEF, storeAId);
    const deputyA = await activeEmployee("考勤副厨师长A", ROLE_CODES.DEPUTY_HEAD_CHEF, storeAId);
    for (const token of [managerA.token, chefA.token, deputyA.token]) {
      const own = await request(app)
        .get(`/api/v1/attendance/manage/board?storeId=${storeAId}&from=${d3}&to=${today}`)
        .set(auth(token));
      expect(own.status).toBe(200);
      const cross = await request(app)
        .get(`/api/v1/attendance/manage/board?storeId=${storeBId}&from=${d3}&to=${today}`)
        .set(auth(token));
      expect(cross.status).toBe(403);
    }
  });

  it("入参校验：缺 storeId / 区间超 62 天 / from 晚于 to → 400", async () => {
    const noStore = await request(app)
      .get(`/api/v1/attendance/manage/board?from=${d3}&to=${today}`)
      .set(auth(managerAToken));
    expect(noStore.status).toBe(400);

    const tooLong = await request(app)
      .get(`/api/v1/attendance/manage/board?storeId=${storeAId}&from=${dayOffset(-70)}&to=${today}`)
      .set(auth(managerAToken));
    expect(tooLong.status).toBe(400);

    const reversed = await request(app)
      .get(`/api/v1/attendance/manage/board?storeId=${storeAId}&from=${today}&to=${d3}`)
      .set(auth(managerAToken));
    expect(reversed.status).toBe(400);
  });

  it("不在数据范围内的门店（含不存在的门店）→ 403（与排班管理同口径：先校验范围再查门店）", async () => {
    const res = await request(app)
      .get(
        `/api/v1/attendance/manage/board?storeId=00000000-0000-4000-8000-000000000000&from=${d3}&to=${today}`,
      )
      .set(auth(managerAToken));
    expect(res.status).toBe(403);
  });
});

describe("考勤管理端：看板 + 补卡 + 复核 + 工时汇总", () => {
  it("准备休息安排：甲昨天休全天；乙明天休上午（其余日期默认全员全天上班）", async () => {
    await putSchedules([
      { employeeId: staffAId, workDate: d1, shiftCode: "REST_FULL" },
      { employeeId: staffA2Id, workDate: dNext, shiftCode: "REST_AM" },
    ]);
  });

  it("看板：默认上班无记录且班次结束 → MISSING；休全天不判缺卡；未来休息安排 → status=null", async () => {
    const rowsA2 = await boardRows(managerAToken, storeAId, d3, dNext, staffA2Id);
    const byDate = new Map(rowsA2.map((row) => [row.workDate as string, row]));

    expect(byDate.get(d2)?.status).toBe("MISSING");
    expect(byDate.get(d2)?.record).toBeNull();
    expect(byDate.get(d2)?.shiftCode).toBe("FULL");
    expect(byDate.get(d2)?.scheduleStartTime).toBe("09:30");
    expect(byDate.get(d2)?.scheduleEndTime).toBe("21:30");

    // 没有休息行的过去日期也按默认上班补齐（不再只返回有排班/有记录的格子）
    expect(byDate.has(d3)).toBe(true);
    expect(byDate.get(d3)?.status).toBe("MISSING");
    expect(byDate.get(d3)?.shiftCode).toBe("FULL");

    // 明天安排了休上午：出现在看板里，但未来还没有到班次结束 → 不算缺卡
    expect(byDate.get(dNext)?.status).toBeNull();
    expect(byDate.get(dNext)?.shiftCode).toBe("REST_AM");
    expect(byDate.get(dNext)?.scheduleStartTime).toBe("16:30");
    expect(byDate.get(dNext)?.employeeName).toBe("考勤员工乙");

    // 甲昨天休全天：显示休息班次，不判缺卡
    const rowsA = await boardRows(managerAToken, storeAId, d1, d1, staffAId);
    expect(rowsA).toHaveLength(1);
    expect(rowsA[0]?.shiftCode).toBe("REST_FULL");
    expect(rowsA[0]?.status).toBeNull();
  });

  it("补卡校验：原因必填、至少一个时间、须落在当天、不能晚于当前、不能补未来", async () => {
    const noReason = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({ employeeId: staffAId, workDate: d2, clockInAt: at(d2, "09:30"), reason: "  " });
    expect(noReason.status).toBe(400);

    const noTime = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({ employeeId: staffAId, workDate: d2, reason: "忘记打卡" });
    expect(noTime.status).toBe(400);

    const otherDay = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d2,
        clockInAt: at(d1, "09:30"),
        reason: "时间填错天",
      });
    expect(otherDay.status).toBe(400);
    expect(String(otherDay.body.message)).toContain("当天");

    const future = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: dNext,
        clockInAt: at(dNext, "09:30"),
        reason: "提前补",
      });
    expect(future.status).toBe(400);

    const futureTime = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: today,
        clockInAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        reason: "未来时间",
      });
    expect(futureTime.status).toBe(400);

    const noClockIn = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d2,
        clockOutAt: at(d2, "21:30"),
        reason: "只想补下班卡",
      });
    expect(noClockIn.status).toBe(400);

    const crossStore = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({ employeeId: staffCId, workDate: d2, clockInAt: at(d2, "09:30"), reason: "跨店补卡" });
    expect(crossStore.status).toBe(403);
  });

  it("补卡：整天没记录 → 补上下班卡，按排班重算为迟到+早退，来源 MANUAL 并留痕", async () => {
    const res = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d2,
        clockInAt: at(d2, "09:40"), // 班次 09:30 + 宽限 5 分 → 迟到 5 分钟
        clockOutAt: at(d2, "21:20"), // 班次 21:30 − 宽限 5 分 → 早退 5 分钟
        reason: "手机没电忘打卡",
      });
    expect(res.status).toBe(201);
    const dto = res.body.data;
    expect(dto.status).toBe("LATE_EARLY_LEAVE");
    expect(dto.lateMinutes).toBe(5);
    expect(dto.earlyLeaveMinutes).toBe(5);
    expect(dto.clockInSource).toBe("MANUAL");
    expect(dto.clockOutSource).toBe("MANUAL");
    expect(dto.patchedByName).toBe("考勤店长A");
    expect(dto.patchedAt).toBeTruthy();
    expect(dto.patchReason).toBe("手机没电忘打卡");
    expect(dto.reviewedAt).toBeNull();
    expect(dto.scheduleShiftCode).toBe("FULL");

    // 已有完整卡 → 再补 409
    const again = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d2,
        clockInAt: at(d2, "09:30"),
        clockOutAt: at(d2, "21:30"),
        reason: "试图改时间",
      });
    expect(again.status).toBe(409);
  });

  it("没有休息安排的员工补卡 → 按默认全天上班重算迟到/早退并写入 FULL 快照，工时按上下班卡算", async () => {
    const res = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffA2Id,
        workDate: d1, // 乙昨天没有休息安排 → 默认全天上班 09:30–21:30
        clockInAt: at(d1, "10:00"), // 09:35 后 → 迟到 25 分钟
        clockOutAt: at(d1, "15:00"), // 21:25 前 → 早退 385 分钟
        reason: "临时来帮忙",
      });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("LATE_EARLY_LEAVE");
    expect(res.body.data.lateMinutes).toBe(25);
    expect(res.body.data.earlyLeaveMinutes).toBe(385);
    expect(res.body.data.scheduleShiftCode).toBe("FULL");
    expect(res.body.data.scheduleStartTime).toBe("09:30");
    expect(res.body.data.scheduleEndTime).toBe("21:30");
  });

  it("补卡：只有上班卡缺下班卡 → 只能补下班卡；补完状态重算、旧复核标记清空", async () => {
    // 大前天：先只补上班卡（09:30 整点，不迟到）
    const patchedIn = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d3,
        clockInAt: at(d3, "09:30"),
        reason: "忘打上班卡",
      });
    expect(patchedIn.status).toBe(201);
    expect(patchedIn.body.data.lateMinutes).toBe(0);
    expect(patchedIn.body.data.recordId ?? patchedIn.body.data.id).toBeTruthy();
    const recordId = patchedIn.body.data.id as string;

    // 此时班次已结束却没下班卡 → 看板读成 MISSING、汇总缺卡 +1
    let rows = await boardRows(managerAToken, storeAId, d3, d3, staffAId);
    expect(rows.length).toBe(1);
    expect(rows[0]?.status).toBe("MISSING");
    expect((rows[0]?.record as Record<string, unknown>).status).toBe("MISSING");

    let item = await summaryItem(managerAToken, storeAId, d3, d3, staffAId);
    expect(item.missingCount).toBe(1);
    expect(item.attendedDays).toBe(1);
    expect(item.workedMinutes).toBe(0);

    // 再补上班卡 → 400（已有上班卡只能补下班卡）
    const tryInAgain = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d3,
        clockInAt: at(d3, "09:35"),
        reason: "想改上班时间",
      });
    expect(tryInAgain.status).toBe(400);

    // 下班卡早于上班卡 → 400
    const wrongOrder = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({ employeeId: staffAId, workDate: d3, clockOutAt: at(d3, "08:00"), reason: "顺序错" });
    expect(wrongOrder.status).toBe(400);

    // 复核这条缺卡记录
    const reviewed = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(managerAToken))
      .send({ recordId });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data.reviewedByName).toBe("考勤店长A");
    expect(reviewed.body.data.reviewedAt).toBeTruthy();

    // 复核幂等：再点一次不覆盖复核时间
    const reviewedAgain = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(managerAToken))
      .send({ recordId });
    expect(reviewedAgain.status).toBe(200);
    expect(reviewedAgain.body.data.reviewedAt).toBe(reviewed.body.data.reviewedAt);

    // 补下班卡 21:30（不早退）→ 状态 NORMAL，工时 12 小时，旧复核标记清空
    const patchedOut = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d3,
        clockOutAt: at(d3, "21:30"),
        reason: "忘打下班卡",
      });
    expect(patchedOut.status).toBe(201);
    expect(patchedOut.body.data.id).toBe(recordId);
    expect(patchedOut.body.data.status).toBe("NORMAL");
    expect(patchedOut.body.data.earlyLeaveMinutes).toBe(0);
    expect(patchedOut.body.data.clockOutSource).toBe("MANUAL");
    expect(patchedOut.body.data.reviewedAt).toBeNull();
    expect(patchedOut.body.data.reviewedByName).toBeNull();

    rows = await boardRows(managerAToken, storeAId, d3, d3, staffAId);
    expect(rows[0]?.status).toBe("NORMAL");
    item = await summaryItem(managerAToken, storeAId, d3, d3, staffAId);
    expect(item.missingCount).toBe(0);
    expect(item.workedMinutes).toBe(720);
  });

  it("休息日补卡 → REST_DAY，不计迟到早退", async () => {
    const res = await request(app)
      .post("/api/v1/attendance/manage/patch")
      .set(auth(managerAToken))
      .send({
        employeeId: staffAId,
        workDate: d1,
        clockInAt: at(d1, "11:00"),
        reason: "休息日来店帮忙",
      });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("REST_DAY");
    expect(res.body.data.lateMinutes).toBe(0);
    expect(res.body.data.earlyLeaveMinutes).toBe(0);
  });

  it("复核：正常的按时打卡记录 → 400 无需复核；跨店复核 403；不存在 404", async () => {
    // 丁：今天没有休息安排，默认全天上班（09:30–21:30），在店内 APP 打卡（有坐标、距离已校验 → 不算异常记录）
    // 只冻结 Date（不动定时器），把「此刻」固定在班次内 09:25：
    // 否则在 21:30 之后跑测试时，缺下班卡的记录会被读时推导成 MISSING，断言随跑测时间飘。
    vi.useFakeTimers({ toFake: ["Date"] });
    let punchStatus = "";
    let recordId = "";
    try {
      vi.setSystemTime(new Date(`${today}T09:25:00+08:00`));
      // access token 有效期 15 分钟且校验用 Date.now()：冻结时间后必须按冻结时刻重新登录，
      // 否则在凌晨/上午跑测试时，真实时间签发的 token 会被判为已过期（401）。
      const fakeStaffToken = await login(staffPunchEmployeeNo, "Active@123456");
      const fakeManagerToken = await login(managerAEmployeeNo, "Active@123456");
      const punch = await request(app)
        .post("/api/v1/attendance/clock-in")
        .set(auth(fakeStaffToken))
        .send(INSIDE);
      expect(punch.status).toBe(201);
      expect(["NORMAL", "LATE"]).toContain(punch.body.data.status);
      expect(punch.body.data.clockInDistance).not.toBeNull();
      punchStatus = punch.body.data.status as string;
      recordId = punch.body.data.id as string;

      const reviewNormal = await request(app)
        .post("/api/v1/attendance/manage/review")
        .set(auth(fakeManagerToken))
        .send({ recordId });
      expect(reviewNormal.status).toBe(400);
    } finally {
      vi.useRealTimers();
    }
    expect(punchStatus).not.toBe("MISSING");

    // B 店店长（无数据范围）复核 A 店记录 → 403
    const crossStore = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(managerBToken))
      .send({ recordId });
    expect(crossStore.status).toBe(403);

    const notFound = await request(app)
      .post("/api/v1/attendance/manage/review")
      .set(auth(managerAToken))
      .send({ recordId: "00000000-0000-4000-8000-000000000000" });
    expect(notFound.status).toBe(404);
  });

  it("工时汇总：甲应出勤 2 / 实出勤 2 / 迟到 1 次 5 分 / 早退 1 次 5 分 / 缺卡 0 / 休息日 1 / 工时 1420 分", async () => {
    // 区间截到昨天，避免「今天是否已过 21:30」影响应出勤/缺卡数字
    const item = await summaryItem(managerAToken, storeAId, d3, d1, staffAId);
    expect(item.scheduledDays).toBe(2);
    expect(item.attendedDays).toBe(2);
    expect(item.lateCount).toBe(1);
    expect(item.lateMinutes).toBe(5);
    expect(item.earlyLeaveCount).toBe(1);
    expect(item.earlyLeaveMinutes).toBe(5);
    expect(item.missingCount).toBe(0);
    expect(item.notScheduledCount).toBe(0);
    expect(item.restDayCount).toBe(1);
    // 前天 09:40→21:20 = 700 分；大前天 09:30→21:30 = 720 分；休息日只有上班卡不计工时
    expect(item.workedMinutes).toBe(1420);
  });

  it("工时汇总：乙默认上班应出勤 3 / 实出勤 1 / 缺卡 2 / 无未排班 / 工时 300 分", async () => {
    const item = await summaryItem(managerAToken, storeAId, d3, d1, staffA2Id);
    expect(item.scheduledDays).toBe(3);
    expect(item.attendedDays).toBe(1);
    expect(item.lateCount).toBe(1);
    expect(item.lateMinutes).toBe(25);
    expect(item.earlyLeaveCount).toBe(1);
    expect(item.earlyLeaveMinutes).toBe(385);
    expect(item.missingCount).toBe(2);
    expect(item.notScheduledCount).toBe(0);
    expect(item.restDayCount).toBe(0);
    expect(item.workedMinutes).toBe(300);
  });

  it("操作日志：补卡与复核都写了 ATTENDANCE_CHANGE / ATTENDANCE", async () => {
    const res = await pool.query(
      `SELECT action, target_type, target_label, reason, operator_name FROM operation_logs
        WHERE action = 'ATTENDANCE_CHANGE' AND store_id = $1 ORDER BY created_at ASC`,
      [storeAId],
    );
    // 5 次补卡 + 1 次复核
    expect(res.rows.length).toBe(6);
    for (const row of res.rows) {
      expect(row.target_type).toBe("ATTENDANCE");
      expect(row.operator_name).toBe("考勤店长A");
    }
    const patchLogs = res.rows.filter((row) => String(row.target_label).includes("补卡"));
    expect(patchLogs.length).toBe(5);
    expect(patchLogs.every((row) => Boolean(row.reason))).toBe(true);
    const reviewLogs = res.rows.filter((row) => String(row.target_label).includes("复核"));
    expect(reviewLogs.length).toBe(1);
  });
});
