/**
 * 考勤打卡业务规则（标准版，2026-12-21 用户确认）。
 *
 * 口径：
 * - 时间只认服务端（`new Date()`），端上只提供定位；员工不能改时间、不能补卡（补卡留给管理端后续）；
 * - 围栏（**任意门店**，不限所属门店：借调 / 跨店支援是常态）：到「任一已配置坐标的在营门店」
 *   ≤ ATTENDANCE_GEOFENCE_RADIUS_M 即通过，记录归属就近那家门店；
 *   全公司都没有可用坐标（或员工所属门店未配置）时不做距离校验，distance 记 null 并在 App 明说，
 *   不假装校验通过；
 * - 迟到 = 上班卡晚于「班次开始 + 宽限 5 分钟」；早退 = 下班卡早于「班次结束 − 宽限」；
 * - 缺卡 = 有排班、班次已结束、但没有下班卡（无记录的那种缺卡由 App 用排班 + 记录合并显示）；
 * - 排班取自 schedule 模块当天一行：未排班 → NOT_SCHEDULED，休全天 → REST_DAY（都不算迟到，留痕待店长核对）。
 *
 * 日期归属：一律按门店时区 Asia/Shanghai 的日历日（中国无夏令时，用固定 +08:00 换算班次时刻）。
 */
import {
  ATTENDANCE_GEOFENCE_RADIUS_M,
  ATTENDANCE_GRACE_MINUTES,
  ERROR_CODES,
  type AttendancePunchInput,
  type AttendanceRecord,
  type AttendanceRecordsQuery,
  type AttendanceRecordsResponse,
  type AttendanceStatus,
  type AttendanceTodayResponse,
  type ScheduleShiftCode,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { getAuthState } from "../employee/employee.service.js";
import { scheduleRepo } from "../schedule/schedule.repo.js";
import type { EmployeeScheduleRow } from "../schedule/schedule.table.js";
import { storeRepo } from "../store/store.repo.js";
import { attendanceRepo } from "./attendance.repo.js";
import type { AttendanceRecordRow } from "./attendance.table.js";

const STORE_TIME_ZONE = "Asia/Shanghai";
/** 中国无夏令时：班次 HH:mm → 具体时刻用固定偏移换算，避免依赖运行环境 TZ */
const STORE_UTC_OFFSET = "+08:00";

/** 门店时区的日历日 YYYY-MM-DD（en-CA 恰好是 YYYY-MM-DD 格式） */
export function storeDateKey(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STORE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** 某天某班次时刻对应的绝对时间（Asia/Shanghai） */
export function instantOf(workDate: string, hhmm: string): Date {
  return new Date(`${workDate}T${hhmm}:00${STORE_UTC_OFFSET}`);
}

/** 分钟差（向上取整：迟到 30 秒也算 1 分钟，不少算员工的责任时长） */
export function minutesBetween(later: Date, earlier: Date): number {
  return Math.max(0, Math.ceil((later.getTime() - earlier.getTime()) / 60_000));
}

/** 门店时区 HH:mm（重复打卡提示用） */
function formatPunchTime(instant: Date): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: STORE_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(instant);
}

export function combineStatus(late: boolean, early: boolean): AttendanceStatus {
  if (late && early) return "LATE_EARLY_LEAVE";
  if (late) return "LATE";
  if (early) return "EARLY_LEAVE";
  return "NORMAL";
}

/** 记录 → DTO；「缺下班卡且班次已过」在读取时推导为 MISSING（不靠定时任务改库） */
export function toDto(
  row: AttendanceRecordRow,
  storeName: string,
  now: Date = new Date(),
): AttendanceRecord {
  let status = row.status as AttendanceStatus;
  const shiftCode = row.scheduleShiftCode as ScheduleShiftCode | null;
  if (
    !row.clockOutAt &&
    row.scheduleEndTime &&
    shiftCode &&
    shiftCode !== "REST_FULL" &&
    now.getTime() > instantOf(row.workDate, row.scheduleEndTime).getTime() &&
    status !== "MISSING"
  ) {
    status = "MISSING";
  }
  return {
    id: row.id,
    storeId: row.storeId,
    storeName,
    employeeId: row.employeeId,
    workDate: row.workDate,
    scheduleShiftCode: shiftCode,
    scheduleStartTime: row.scheduleStartTime,
    scheduleEndTime: row.scheduleEndTime,
    clockInAt: row.clockInAt ? row.clockInAt.toISOString() : null,
    clockOutAt: row.clockOutAt ? row.clockOutAt.toISOString() : null,
    clockInDistance: row.clockInDistance,
    clockInAccuracy: row.clockInAccuracy,
    clockOutDistance: row.clockOutDistance,
    clockOutAccuracy: row.clockOutAccuracy,
    status,
    lateMinutes: row.lateMinutes,
    earlyLeaveMinutes: row.earlyLeaveMinutes,
    geofenceRadiusM: row.geofenceRadius,
    clockInSource: row.clockInSource as "APP" | "MANUAL",
    clockOutSource: row.clockOutSource as "APP" | "MANUAL" | null,
    patchedByName: row.patchedByName,
    patchedAt: row.patchedAt ? row.patchedAt.toISOString() : null,
    patchReason: row.patchReason,
    reviewedByName: row.reviewedByName,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
  };
}

/** 当前登录者（ACTIVE 员工即可打卡；是否在门店范围内由围栏判定，不看所属门店） */
async function currentEmployee(): Promise<{
  id: string;
  name: string;
  storeId: string | null;
}> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录状态无效，请重新登录", 401);
  if (state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以打卡", 403);
  }
  return { id: state.authUser.id, name: state.authUser.name, storeId: state.authUser.storeId };
}

/** 当天排班（未排班 = null） */
async function scheduleOf(
  employeeId: string,
  workDate: string,
): Promise<EmployeeScheduleRow | null> {
  const rows = await scheduleRepo.listByEmployeeRange(employeeId, workDate, workDate);
  return rows[0] ?? null;
}

interface PunchTarget {
  storeId: string;
  storeName: string;
  /** 距门店米数；未做距离校验时为 null（不谎报 0） */
  distance: number | null;
  /** 未做距离校验的原因，落到记录 note 上，店长复核时看得懂 */
  note: string | null;
}

/**
 * 判定「这次打卡算哪家门店、离多远」。
 *
 * 规则（用户 2026-12-21 明确：任意门店可打卡，因为有借调）：
 * 1. 候选 = 在营且配置了坐标的门店（全部，不按数据范围过滤——人会站在自己没权限的店里）；
 * 2. 最近一家 ≤ 100 米 → 通过，归属该店（借调员工因此在支援门店打卡也合规）；
 * 3. 都超出 100 米：
 *    · 员工所属门店没配坐标 → 无法判定位置，允许打卡并记「未做距离校验」（不假装通过、也不无故拒绝）；
 *    · 所属门店配了坐标但人也超范围 → 拒绝，文案给出最近门店与实测距离；
 *    · 全公司都没有可用坐标 → 同样走「无法判定」分支；连所属门店都没有则要求先绑定门店或补坐标。
 */
async function resolvePunchTarget(
  employeeStoreId: string | null,
  punch: AttendancePunchInput,
): Promise<PunchTarget> {
  // PostGIS 空间查询：命中半径内最近的在营门店（geography 口径，米；走 GIST 索引）
  const nearest = await storeRepo.findNearestStore(punch, ATTENDANCE_GEOFENCE_RADIUS_M);
  if (nearest) {
    return {
      storeId: nearest.id,
      storeName: nearest.name,
      distance: Math.round(nearest.distanceMeters),
      note: null,
    };
  }

  const home = employeeStoreId ? await storeRepo.findById(employeeStoreId) : null;
  const homeConfigured = Boolean(home && home.latitude !== null && home.longitude !== null);
  const hasAnyLocation = await storeRepo.hasActiveWithLocation();

  // 无法判定位置的两种情况：所属门店没配坐标，或全公司都没有可用坐标
  if (home && !homeConfigured) {
    return {
      storeId: home.id,
      storeName: home.name,
      distance: null,
      note: UNVERIFIED_GEOFENCE_NOTE,
    };
  }
  if (!hasAnyLocation) {
    if (home) {
      return {
        storeId: home.id,
        storeName: home.name,
        distance: null,
        note: UNVERIFIED_GEOFENCE_NOTE,
      };
    }
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "当前没有任何门店配置了坐标，无法判定打卡位置；请联系总部补录门店坐标后再打卡",
      400,
    );
  }

  // 能判定、但人确实不在任何门店范围内：文案给出最近门店与实测距离
  const farthest = await storeRepo.findNearestStore(punch);
  throw new BusinessError(
    ERROR_CODES.VALIDATION_FAILED,
    `不在任何门店 ${ATTENDANCE_GEOFENCE_RADIUS_M} 米范围内（最近「${
      farthest?.name ?? "—"
    }」约 ${Math.round(farthest?.distanceMeters ?? 0)} 米），请到店后再打卡；借调 / 支援请到对应门店打卡`,
    400,
  );
}

/** 把多条说明合成一条 note（空值丢弃，长度受 DB varchar(200) 约束） */
function joinNotes(...notes: (string | null)[]): string | null {
  const merged = notes.filter((note): note is string => Boolean(note)).join("；");
  return merged ? merged.slice(0, 200) : null;
}

/** 未做距离校验时落到记录上的说明（员工端与店长复核看同一条文案） */
const UNVERIFIED_GEOFENCE_NOTE = "所属门店未配置坐标，本次打卡未做距离校验";

/** 定位精度较差时留痕（不阻断打卡：手机在室内本来就容易漂移） */
function accuracyNote(accuracy: number | null | undefined): string | null {
  if (accuracy === null || accuracy === undefined) return null;
  if (accuracy <= 200) return null;
  return `定位精度较差（约 ${Math.round(accuracy)} 米）`;
}

/** 上班卡：判定迟到，写入排班快照 */
export async function clockIn(punch: AttendancePunchInput): Promise<AttendanceRecord> {
  const employee = await currentEmployee();
  const now = new Date();
  const workDate = storeDateKey(now);

  const existing = await attendanceRepo.findByEmployeeDate(employee.id, workDate);
  if (existing?.clockInAt) {
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      `今天已经打过上班卡（${formatPunchTime(existing.clockInAt)}），无需重复打卡`,
      409,
    );
  }

  const target = await resolvePunchTarget(employee.storeId, punch);
  const schedule = await scheduleOf(employee.id, workDate);
  const shiftCode = (schedule?.shiftCode as ScheduleShiftCode | null) ?? null;

  let status: AttendanceStatus = "NORMAL";
  let lateMinutes = 0;
  if (!schedule) {
    status = "NOT_SCHEDULED";
  } else if (shiftCode === "REST_FULL") {
    status = "REST_DAY";
  } else if (schedule.startTime) {
    const graceEnd = instantOf(workDate, schedule.startTime);
    graceEnd.setMinutes(graceEnd.getMinutes() + ATTENDANCE_GRACE_MINUTES);
    lateMinutes = minutesBetween(now, graceEnd);
    status = combineStatus(lateMinutes > 0, false);
  }

  const inserted = await attendanceRepo.insertIfAbsent({
    storeId: target.storeId,
    employeeId: employee.id,
    workDate,
    scheduleShiftCode: shiftCode,
    scheduleStartTime: schedule?.startTime ?? null,
    scheduleEndTime: schedule?.endTime ?? null,
    clockInAt: now,
    clockInLatitude: punch.latitude.toFixed(6),
    clockInLongitude: punch.longitude.toFixed(6),
    clockInDistance: target.distance,
    clockInAccuracy:
      punch.accuracy === null || punch.accuracy === undefined ? null : Math.round(punch.accuracy),
    clockInSource: "APP",
    status,
    lateMinutes,
    earlyLeaveMinutes: 0,
    geofenceRadius: ATTENDANCE_GEOFENCE_RADIUS_M,
    note: joinNotes(target.note, accuracyNote(punch.accuracy)),
  });
  if (!inserted) {
    // 并发双击 / 弱网重试：另一请求已先插入今天的上班卡，按重复打卡返回 409 而不是 500
    const latest = await attendanceRepo.findByEmployeeDate(employee.id, workDate);
    const at = latest?.clockInAt ? formatPunchTime(latest.clockInAt) : null;
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      at ? `今天已经打过上班卡（${at}），无需重复打卡` : "今天已经打过上班卡，无需重复打卡",
      409,
    );
  }
  return toDto(inserted, target.storeName);
}

/** 下班卡：判定早退；与迟到合并成一档状态 */
export async function clockOut(punch: AttendancePunchInput): Promise<AttendanceRecord> {
  const employee = await currentEmployee();
  const now = new Date();
  const workDate = storeDateKey(now);

  const existing = await attendanceRepo.findByEmployeeDate(employee.id, workDate);
  if (!existing?.clockInAt) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "今天还没有上班卡，请先签到再签退（漏打上班卡请找店长核对）",
      400,
    );
  }
  if (existing.clockOutAt) {
    throw new BusinessError(ERROR_CODES.CONFLICT, "今天已经打过下班卡，无需重复打卡", 409);
  }

  // 下班卡同样按「任一门店 100 米」校验（下班路上在别家店门口点也可能是真事），
  // 但记录归属仍是上班卡的打卡门店，不改写 storeId。
  const target = await resolvePunchTarget(employee.storeId, punch);
  const shiftCode = existing.scheduleShiftCode as ScheduleShiftCode | null;
  let earlyLeaveMinutes = 0;
  if (shiftCode && shiftCode !== "REST_FULL" && existing.scheduleEndTime) {
    const graceStart = instantOf(workDate, existing.scheduleEndTime);
    graceStart.setMinutes(graceStart.getMinutes() - ATTENDANCE_GRACE_MINUTES);
    earlyLeaveMinutes = minutesBetween(graceStart, now);
  }

  // 未排班 / 休息日打卡的判定不被下班卡覆盖（那是店长要看的事实）
  const status: AttendanceStatus =
    existing.status === "NOT_SCHEDULED" || existing.status === "REST_DAY"
      ? (existing.status as AttendanceStatus)
      : combineStatus(existing.lateMinutes > 0, earlyLeaveMinutes > 0);

  const updated = await attendanceRepo.updateClockOut(existing.id, {
    clockOutAt: now,
    clockOutLatitude: punch.latitude.toFixed(6),
    clockOutLongitude: punch.longitude.toFixed(6),
    clockOutDistance: target.distance,
    clockOutAccuracy:
      punch.accuracy === null || punch.accuracy === undefined ? null : Math.round(punch.accuracy),
    clockOutSource: "APP",
    status,
    earlyLeaveMinutes,
    note: existing.note ?? joinNotes(target.note, accuracyNote(punch.accuracy)),
  });
  if (!updated) {
    // 并发双击签退：另一请求已先写入下班卡，按重复打卡返回 409
    const latest = await attendanceRepo.findById(existing.id);
    const at = latest?.clockOutAt ? formatPunchTime(latest.clockOutAt) : null;
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      at ? `今天已经打过下班卡（${at}），无需重复打卡` : "今天已经打过下班卡，无需重复打卡",
      409,
    );
  }
  return toDto(updated, target.storeName);
}

/** 今日概览：排班 + 记录 + 下一步动作（App 打卡页唯一数据源，端上不自己推算状态） */
export async function getToday(): Promise<AttendanceTodayResponse> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const now = new Date();
  const workDate = storeDateKey(now);
  const state = await getAuthState(ctx.userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录状态无效，请重新登录", 401);

  const homeStoreId = state.authUser.storeId;
  const [homeStore, schedule, record, geofenceConfigured] = await Promise.all([
    homeStoreId ? storeRepo.findById(homeStoreId) : Promise.resolve(null),
    scheduleOf(state.authUser.id, workDate),
    attendanceRepo.findByEmployeeDate(state.authUser.id, workDate),
    storeRepo.hasActiveWithLocation(),
  ]);

  // 记录上的门店 = 打卡发生地（借调时与所属门店不同）；没记录时先展示所属门店
  const punchStore = record ? ((await storeRepo.findById(record.storeId)) ?? homeStore) : homeStore;
  const dto = record ? toDto(record, punchStore?.name ?? homeStore?.name ?? "", now) : null;
  const nextAction: AttendanceTodayResponse["nextAction"] = !dto
    ? "CLOCK_IN"
    : dto.clockOutAt
      ? "DONE"
      : "CLOCK_OUT";

  return {
    date: workDate,
    serverTime: now.toISOString(),
    store: punchStore ? { id: punchStore.id, name: punchStore.name } : null,
    homeStore: homeStore ? { id: homeStore.id, name: homeStore.name } : null,
    geofenceConfigured,
    schedule: schedule
      ? {
          shiftCode: schedule.shiftCode as ScheduleShiftCode,
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          note: schedule.note,
        }
      : null,
    record: dto,
    nextAction,
    geofenceRadiusM: ATTENDANCE_GEOFENCE_RADIUS_M,
  };
}

/** 我的考勤记录（本人视角：只按登录者查，不接受客户端传员工/门店） */
export async function listMyRecords(
  query: AttendanceRecordsQuery,
): Promise<AttendanceRecordsResponse> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const rows = await attendanceRepo.listByEmployeeRange(ctx.userId, query.from, query.to);
  const storeIds = [...new Set(rows.map((row) => row.storeId))];
  const stores = await storeRepo.listByIds(storeIds);
  const nameById = new Map(stores.map((store) => [store.id, store.name]));
  const now = new Date();
  return {
    from: query.from,
    to: query.to,
    entries: rows.map((row) => toDto(row, nameById.get(row.storeId) ?? "", now)),
  };
}
