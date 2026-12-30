/**
 * 考勤管理视角（/manage/*，相对 /me/* 本人视角）：看板、工时汇总、补卡、复核。
 * - 读（看板 / 工时汇总）：只认 attendance:read；写（补卡 / 复核）：只认 attendance:manage ——
 *   两枚码都归门店管理层（店长 / 经理 / 厨师长，副厨师长继承），读 / 写正交（与 stock:purchase:read/write 同口径）；
 * - 2026-12-22 口径：考勤由门店管理；管理端按职能负责考勤，当前总部尚无该职能角色（未来「总部-人事」），
 *   落地后授予 attendance:read 即可只读查询（管理端不写入、不介入）。
 *
 * 为什么单开一个文件而不是塞进 attendance.service.ts：
 * 打卡（本人视角）与考勤管理（管理者视角）的权限、数据范围、写入审计完全不同；
 * 共用的是「怎么判定迟到/早退/缺卡」那套纯规则（从 attendance.service 导出复用，口径不会分叉）。
 *
 * 口径（2026-12-30 全员默认上班）：
 * - 权限：路由层 requirePermission 声明，service 内再 assertPermission 兜底（读：read；写：manage）；
 * - 数据范围：看板/汇总按 storeId 校验门店在范围内；补卡按员工归属门店；复核按记录归属门店；
 * - 默认上班：本店在职员工从入职日起每天默认全天上班（09:30–21:30），只有休息行覆盖默认；
 *   看板/汇总按「在职员工 × 日期（入职日起、截至今天）」补齐默认格，未来的日期不预判缺卡；
 * - 补卡：有权限的门店管理层直接补（无审批流），原因必填，来源记 MANUAL，清空旧复核标记，同事务写 ATTENDANCE_CHANGE 操作日志；
 * - 复核：对异常记录（休息日 / 缺卡 / 未做距离校验 / 历史未排班）点「已核对」，幂等，写复核人快照；
 * - 工时：只统计当天上下班卡都有的记录（clockOut − clockIn 之和），没有下班卡的不瞎估。
 */
import {
  ATTENDANCE_GEOFENCE_RADIUS_M,
  ATTENDANCE_GRACE_MINUTES,
  ERROR_CODES,
  PERMISSIONS,
  isAttendanceRecordAbnormal,
  resolveEffectiveSchedule,
  type AttendanceBoardResponse,
  type AttendanceBoardRow,
  type AttendanceManageQuery,
  type AttendancePatchInput,
  type AttendanceRecord,
  type AttendanceReviewInput,
  type AttendanceStatus,
  type AttendanceSummaryItem,
  type AttendanceSummaryResponse,
  type EffectiveSchedule,
  type ScheduleShiftCode,
} from "@restaurant/shared";
import { eq, inArray } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { getAuthState } from "../employee/employee.service.js";
import { notifyEmployees } from "../notification/notification.service.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { scheduleRepo } from "../schedule/schedule.repo.js";
import type { EmployeeScheduleRow } from "../schedule/schedule.table.js";
import { storeRepo } from "../store/store.repo.js";
import type { StoreRow } from "../store/store.table.js";
import {
  assertPermission,
  assertStoreInScope,
  requireWritable,
  resolveStoreScope,
} from "../store/store.scope.js";
import { attendanceRepo } from "./attendance.repo.js";
import { attendanceRecords, type AttendanceRecordRow } from "./attendance.table.js";
import {
  combineStatus,
  instantOf,
  minutesBetween,
  storeDateKey,
  toDto,
} from "./attendance.service.js";

const MANAGE_PERMISSION_MESSAGE = "无考勤管理权限";
const READ_PERMISSION_MESSAGE = "无考勤查看权限";

/** 排班需要上班的班次（FULL / 两种半天班）；REST_FULL 是休全天 */
function isWorkShift(shiftCode: string | null): boolean {
  return shiftCode === "FULL" || shiftCode === "REST_AM" || shiftCode === "REST_PM";
}

/** 纯日期加减（UTC 正午避免跨时区/夏令时）；返回 YYYY-MM-DD */
function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = new Date(`${dateKey}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

interface Operator {
  id: string;
  name: string;
}

/** 当前操作人（须为在职员工） */
async function currentOperator(): Promise<Operator> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "登录状态无效，请重新登录", 401);
  if (state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以管理考勤", 403);
  }
  return { id: state.authUser.id, name: state.authUser.name };
}

/** 看板 / 汇总共用（只读）：先判 attendance:read（失败即 403「无考勤查看权限」，不白跑 scope 查询），再判门店在数据范围内且存在 */
async function resolveReadableStore(storeId: string): Promise<StoreRow> {
  assertPermission(READ_PERMISSION_MESSAGE, PERMISSIONS.ATTENDANCE_READ);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const store = await storeRepo.findById(storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  return store;
}

interface Person {
  id: string;
  name: string;
  employeeNo: string;
}

/** 员工姓名表：本店在职名单 + 记录里出现的外店/离职员工（借调、调店后仍要看历史） */
async function buildPeopleMap(roster: Person[], extraIds: string[]): Promise<Map<string, Person>> {
  const map = new Map<string, Person>();
  for (const p of roster) map.set(p.id, p);
  const missing = [...new Set(extraIds)].filter((id) => !map.has(id));
  if (missing.length > 0) {
    const rows = await db
      .select({ id: employees.id, name: employees.name, employeeNo: employees.employeeNo })
      .from(employees)
      .where(inArray(employees.id, missing));
    for (const row of rows) map.set(row.id, row);
  }
  return map;
}

function keyOf(employeeId: string, workDate: string): string {
  return `${employeeId}|${workDate}`;
}

interface ManageData {
  store: StoreRow;
  roster: Person[];
  rosterIds: Set<string>;
  scheduleByKey: Map<string, EmployeeScheduleRow>;
  recordByKey: Map<string, AttendanceRecordRow>;
  people: Map<string, Person>;
  /** 需要展示/统计的（员工, 日期）格子：含在职员工默认上班补齐格、休息安排、打卡记录 */
  cells: { employeeId: string; workDate: string }[];
}

async function loadManageData(store: StoreRow, query: AttendanceManageQuery): Promise<ManageData> {
  const [roster, schedules, records] = await Promise.all([
    scheduleRepo.listActiveRoster(store.id, store.orgUnitId),
    scheduleRepo.listByStoreRange(store.id, query.from, query.to),
    attendanceRepo.listByStoreRange(store.id, query.from, query.to),
  ]);

  const scheduleByKey = new Map<string, EmployeeScheduleRow>();
  const recordByKey = new Map<string, AttendanceRecordRow>();
  const cellKeys = new Set<string>();
  for (const row of schedules) {
    scheduleByKey.set(keyOf(row.employeeId, row.workDate), row);
    cellKeys.add(keyOf(row.employeeId, row.workDate));
  }
  for (const row of records) {
    recordByKey.set(keyOf(row.employeeId, row.workDate), row);
    cellKeys.add(keyOf(row.employeeId, row.workDate));
  }

  // 全员每天默认上班：本店在职员工从入职日起、截至今天（区间内）都补齐格子；
  // 只有休息安排覆盖默认；未来日期不预判缺卡，只有显式休息安排才出现。
  const today = storeDateKey(new Date());
  const endDate = query.to < today ? query.to : today;
  if (query.from <= endDate) {
    for (const member of roster) {
      const startDate = member.hireDate > query.from ? member.hireDate : query.from;
      if (startDate > endDate) continue;
      for (let date = startDate; date <= endDate; date = shiftDateKey(date, 1)) {
        cellKeys.add(keyOf(member.id, date));
      }
    }
  }

  const rosterIds = new Set(roster.map((member) => member.id));
  const extraIds = [...cellKeys].map((key) => key.split("|")[0]!);
  const people = await buildPeopleMap(roster, extraIds);

  const cells = [...cellKeys].map((key) => {
    const [employeeId, workDate] = key.split("|") as [string, string];
    return { employeeId, workDate };
  });
  cells.sort((a, b) => {
    const noA = people.get(a.employeeId)?.employeeNo ?? "";
    const noB = people.get(b.employeeId)?.employeeNo ?? "";
    if (noA !== noB) return noA.localeCompare(noB);
    if (a.employeeId !== b.employeeId) return a.employeeId.localeCompare(b.employeeId);
    return a.workDate.localeCompare(b.workDate);
  });

  return { store, roster, rosterIds, scheduleByKey, recordByKey, people, cells };
}

/**
 * 某个格子的生效排班：
 * - 本店在职员工即便没有休息行，也按默认全天上班（09:30–21:30）返回；
 * - 非在职名单里出现的历史员工（借调/离职）只有存在历史排班行时才解析，否则保持 null（不追溯默认上班）。
 */
function effectiveScheduleOf(
  data: ManageData,
  employeeId: string,
  key: string,
): EffectiveSchedule | null {
  const schedule = data.scheduleByKey.get(key) ?? null;
  if (!schedule && !data.rosterIds.has(employeeId)) return null;
  return resolveEffectiveSchedule(schedule);
}

/** 排班在「现在」是否已经结束（用来判「有排班没打卡 → 缺卡」；还没到的班不算缺） */
function shiftEnded(workDate: string, endTime: string | null, now: Date): boolean {
  if (!endTime) return false;
  return now.getTime() > instantOf(workDate, endTime).getTime();
}

/**
 * 考勤看板：门店区间内每人每天的考勤明细（在职员工从入职日起截至今天补齐默认上班格，另含休息安排与记录）。
 * 有记录 → 记录状态（含读时推导的 MISSING）；默认上班/上班半天但班次已结束且无记录 → MISSING；
 * 休全天或尚未结束 → status 为 null。
 */
export async function getAttendanceBoard(
  query: AttendanceManageQuery,
): Promise<AttendanceBoardResponse> {
  const store = await resolveReadableStore(query.storeId);
  const data = await loadManageData(store, query);
  const now = new Date();

  const rows: AttendanceBoardRow[] = data.cells.map(({ employeeId, workDate }) => {
    const key = keyOf(employeeId, workDate);
    const effective = effectiveScheduleOf(data, employeeId, key);
    const record = data.recordByKey.get(key) ?? null;
    const person = data.people.get(employeeId);

    let status: AttendanceStatus | null = null;
    let recordDto: AttendanceRecord | null = null;
    if (record) {
      recordDto = toDto(record, store.name, now);
      status = recordDto.status;
    } else if (
      effective &&
      isWorkShift(effective.shiftCode) &&
      shiftEnded(workDate, effective.endTime, now)
    ) {
      status = "MISSING";
    }

    return {
      employeeId,
      employeeName: person?.name ?? "未知员工",
      employeeNo: person?.employeeNo ?? "",
      workDate,
      shiftCode: (effective?.shiftCode as ScheduleShiftCode | null) ?? null,
      scheduleStartTime: effective?.startTime ?? null,
      scheduleEndTime: effective?.endTime ?? null,
      status,
      record: recordDto,
    };
  });

  return {
    storeId: store.id,
    storeName: store.name,
    from: query.from,
    to: query.to,
    rows,
  };
}

/**
 * 工时统计（每人区间汇总）：应出勤 / 实出勤 / 迟到早退次数与分钟 / 缺卡 / 未排班 / 休息日 / 工时。
 * 应出勤按「每天默认上班 - 休全天」推导（只算今天及以前）；只给数字不折算钱；没有下班卡的天不计工时。
 */
export async function getAttendanceSummary(
  query: AttendanceManageQuery,
): Promise<AttendanceSummaryResponse> {
  const store = await resolveReadableStore(query.storeId);
  const data = await loadManageData(store, query);
  const now = new Date();
  const today = storeDateKey(now);

  const accByEmployee = new Map<string, AttendanceSummaryItem>();
  for (const person of data.people.values()) {
    accByEmployee.set(person.id, {
      employeeId: person.id,
      employeeName: person.name,
      employeeNo: person.employeeNo,
      scheduledDays: 0,
      attendedDays: 0,
      lateCount: 0,
      lateMinutes: 0,
      earlyLeaveCount: 0,
      earlyLeaveMinutes: 0,
      missingCount: 0,
      notScheduledCount: 0,
      restDayCount: 0,
      workedMinutes: 0,
    });
  }

  for (const { employeeId, workDate } of data.cells) {
    const item = accByEmployee.get(employeeId);
    if (!item) continue;
    const key = keyOf(employeeId, workDate);
    const effective = effectiveScheduleOf(data, employeeId, key);
    const record = data.recordByKey.get(key) ?? null;

    if (effective && isWorkShift(effective.shiftCode) && workDate <= today) {
      item.scheduledDays += 1;
    }

    if (record) {
      const dto = toDto(record, store.name, now);
      // 出勤天数与应出勤同口径（默认上班/半天休且有上班卡，含补卡）；休息日/历史未排班打卡单独计数
      if (dto.status !== "NOT_SCHEDULED" && dto.status !== "REST_DAY") item.attendedDays += 1;
      if (record.lateMinutes > 0) {
        item.lateCount += 1;
        item.lateMinutes += record.lateMinutes;
      }
      if (record.earlyLeaveMinutes > 0) {
        item.earlyLeaveCount += 1;
        item.earlyLeaveMinutes += record.earlyLeaveMinutes;
      }
      if (dto.status === "MISSING") item.missingCount += 1;
      if (dto.status === "NOT_SCHEDULED") item.notScheduledCount += 1;
      if (dto.status === "REST_DAY") item.restDayCount += 1;
      if (record.clockInAt && record.clockOutAt) {
        item.workedMinutes += minutesBetween(record.clockOutAt, record.clockInAt);
      }
      continue;
    }

    // 没记录：默认上班/半天休且班次已结束 → 整天缺卡
    if (
      effective &&
      isWorkShift(effective.shiftCode) &&
      shiftEnded(workDate, effective.endTime, now)
    ) {
      item.missingCount += 1;
    }
  }

  const items = [...accByEmployee.values()].sort(
    (a, b) => a.employeeNo.localeCompare(b.employeeNo) || a.employeeId.localeCompare(b.employeeId),
  );

  return {
    storeId: store.id,
    storeName: store.name,
    from: query.from,
    to: query.to,
    items,
  };
}

/**
 * 补卡：给某员工某天补上班卡 / 下班卡（至少一项），必须写原因。
 * 只允许：整天没记录 → 补上班卡（可同补下班卡）；有上班卡缺下班卡 → 只补下班卡。
 * 补完按「排班快照 + 补卡时间」重算迟到 / 早退 / 缺卡，来源记 MANUAL，清空旧复核标记，写操作日志。
 */
export async function patchAttendance(input: AttendancePatchInput): Promise<AttendanceRecord> {
  const operator = await currentOperator();
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertPermission(MANAGE_PERMISSION_MESSAGE, PERMISSIONS.ATTENDANCE_MANAGE);

  const now = new Date();
  const today = storeDateKey(now);
  if (input.workDate > today) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不能给未来的日期补卡", 400);
  }

  const targetState = await getAuthState(input.employeeId);
  if (!targetState) throw new BusinessError(ERROR_CODES.NOT_FOUND, "员工不存在", 404);
  if (targetState.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "只能给在职员工补卡", 400);
  }
  const employee = targetState.authUser;

  // 归属门店：storeId 优先，为空时用门店组织节点（双轨归属，与排班管理同口径）
  const store = employee.storeId
    ? await storeRepo.findById(employee.storeId)
    : employee.orgUnitId
      ? await storeRepo.findByOrgUnitId(employee.orgUnitId)
      : null;
  if (!store) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "该员工未绑定门店，无法补卡；请先为其绑定门店",
      400,
    );
  }
  assertStoreInScope(scope, store.id);

  const roster = await scheduleRepo.listActiveRoster(store.id, store.orgUnitId);
  if (!roster.some((member) => member.id === employee.id)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "只能为本店在职员工补卡", 403);
  }

  const clockInAt = input.clockInAt ? new Date(input.clockInAt) : null;
  const clockOutAt = input.clockOutAt ? new Date(input.clockOutAt) : null;
  const times: [string, Date | null][] = [
    ["上班卡", clockInAt],
    ["下班卡", clockOutAt],
  ];
  for (const [label, at] of times) {
    if (!at) continue;
    if (storeDateKey(at) !== input.workDate) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `${label}时间必须落在 ${input.workDate} 当天内`,
        400,
      );
    }
    if (at.getTime() > now.getTime()) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `${label}时间不能晚于当前时间`, 400);
    }
  }

  const existing = await attendanceRepo.findByEmployeeDate(employee.id, input.workDate);
  if (existing?.clockInAt && existing.clockOutAt) {
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      "该员工当天已有完整的上班卡与下班卡，不能补卡",
      409,
    );
  }

  // 合并出补卡后的最终卡况
  let nextClockIn: Date;
  let nextClockOut: Date | null;
  let clockOutSource: "APP" | "MANUAL" | null;
  if (existing?.clockInAt) {
    if (clockInAt) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "当天已有上班卡，只能补下班卡", 400);
    }
    if (!clockOutAt) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "请填写下班卡时间", 400);
    }
    nextClockIn = existing.clockInAt;
    nextClockOut = clockOutAt;
    clockOutSource = "MANUAL";
  } else {
    if (!clockInAt) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "当天没有考勤记录，补卡必须填写上班卡时间（可同时补下班卡）",
        400,
      );
    }
    nextClockIn = clockInAt;
    nextClockOut = clockOutAt;
    clockOutSource = clockOutAt ? "MANUAL" : null;
  }
  if (nextClockOut && nextClockOut.getTime() <= nextClockIn.getTime()) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "下班卡时间必须晚于上班卡时间", 400);
  }

  // 排班快照：已有记录带快照就沿用（锁定当时班次，之后改排班不影响历史判定）；
  // 否则取当天生效排班：没有休息行 / 历史 FULL 行 → 默认全天上班（09:30–21:30）；休全天 → REST_DAY
  const hasSnapshot = Boolean(existing && existing.scheduleShiftCode);
  const liveRows = hasSnapshot
    ? []
    : await scheduleRepo.listByEmployeeRange(employee.id, input.workDate, input.workDate);
  const effective = resolveEffectiveSchedule(liveRows[0] ?? null);
  const shiftCode = (
    hasSnapshot ? existing!.scheduleShiftCode : effective.shiftCode
  ) as ScheduleShiftCode;
  const startTime = hasSnapshot ? existing!.scheduleStartTime : effective.startTime;
  const endTime = hasSnapshot ? existing!.scheduleEndTime : effective.endTime;

  let status: AttendanceStatus;
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;
  if (shiftCode === "REST_FULL") {
    status = "REST_DAY";
  } else {
    if (startTime) {
      const graceEnd = instantOf(input.workDate, startTime);
      graceEnd.setMinutes(graceEnd.getMinutes() + ATTENDANCE_GRACE_MINUTES);
      lateMinutes = minutesBetween(nextClockIn, graceEnd);
    }
    if (nextClockOut && endTime) {
      const graceStart = instantOf(input.workDate, endTime);
      graceStart.setMinutes(graceStart.getMinutes() - ATTENDANCE_GRACE_MINUTES);
      earlyLeaveMinutes = minutesBetween(graceStart, nextClockOut);
    }
    status = combineStatus(lateMinutes > 0, earlyLeaveMinutes > 0);
  }

  const auditFields = {
    patchedBy: operator.id,
    patchedByName: operator.name,
    patchedAt: now,
    patchReason: input.reason,
    // 补卡改动了记录本身，旧的「已核对」作废，需店长重新看一眼
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
  };

  const saved = await db.transaction(async (tx) => {
    let row: AttendanceRecordRow;
    if (existing) {
      const [updated] = await tx
        .update(attendanceRecords)
        .set({
          scheduleShiftCode: shiftCode,
          scheduleStartTime: startTime,
          scheduleEndTime: endTime,
          clockOutAt: nextClockOut,
          clockOutSource,
          status,
          lateMinutes,
          earlyLeaveMinutes,
          note: existing.note ?? "店长补卡",
          ...auditFields,
          updatedAt: now,
        })
        .where(eq(attendanceRecords.id, existing.id))
        .returning();
      if (!updated) throw new Error("补卡失败");
      row = updated;
    } else {
      const [inserted] = await tx
        .insert(attendanceRecords)
        .values({
          storeId: store.id,
          employeeId: employee.id,
          workDate: input.workDate,
          scheduleShiftCode: shiftCode,
          scheduleStartTime: startTime,
          scheduleEndTime: endTime,
          clockInAt: nextClockIn,
          clockInSource: "MANUAL",
          clockOutAt: nextClockOut,
          clockOutSource,
          status,
          lateMinutes,
          earlyLeaveMinutes,
          geofenceRadius: ATTENDANCE_GEOFENCE_RADIUS_M,
          note: "店长补卡",
          ...auditFields,
        })
        .returning();
      if (!inserted) throw new Error("补卡失败");
      row = inserted;
    }

    await recordOperationLogTx(tx, {
      storeId: store.id,
      action: "ATTENDANCE_CHANGE",
      targetType: "ATTENDANCE",
      targetId: row.id,
      targetLabel: `${employee.name} ${input.workDate} 补卡`,
      before: existing
        ? {
            clockInAt: existing.clockInAt ? existing.clockInAt.toISOString() : null,
            clockOutAt: existing.clockOutAt ? existing.clockOutAt.toISOString() : null,
            status: existing.status,
            lateMinutes: existing.lateMinutes,
            earlyLeaveMinutes: existing.earlyLeaveMinutes,
          }
        : null,
      after: {
        workDate: input.workDate,
        clockInAt: nextClockIn.toISOString(),
        clockOutAt: nextClockOut ? nextClockOut.toISOString() : null,
        status,
        lateMinutes,
        earlyLeaveMinutes,
      },
      reason: input.reason,
      operatorId: operator.id,
      operatorName: operator.name,
    });

    return row;
  });

  // 补卡结果通知本人（操作者给自己补卡不通知）
  await notifyEmployees({
    employeeIds: [employee.id],
    type: "ATTENDANCE_PATCHED",
    title: "考勤补卡已完成",
    body: `${input.workDate} 考勤已由 ${operator.name} 补卡，点开查看`,
    data: { route: "/attendance" },
    excludeEmployeeId: operator.id,
  });

  return toDto(saved, store.name, now);
}

/**
 * 复核：店长确认一条异常打卡记录（未排班 / 休息日 / 缺卡 / 未做距离校验）。
 * 幂等：已复核过的直接返回原复核信息，不覆盖复核人；正常打卡记录拒绝（无需复核）。
 */
export async function reviewAttendance(input: AttendanceReviewInput): Promise<AttendanceRecord> {
  const operator = await currentOperator();
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertPermission(MANAGE_PERMISSION_MESSAGE, PERMISSIONS.ATTENDANCE_MANAGE);

  const record = await attendanceRepo.findById(input.recordId);
  if (!record) throw new BusinessError(ERROR_CODES.NOT_FOUND, "考勤记录不存在", 404);
  assertStoreInScope(scope, record.storeId);

  const store = await storeRepo.findById(record.storeId);
  const storeName = store?.name ?? "";
  if (record.reviewedAt) return toDto(record, storeName);

  const dto = toDto(record, storeName);
  if (!isAttendanceRecordAbnormal(dto)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "该记录按时打卡、无异常，无需复核", 400);
  }

  const now = new Date();
  const saved = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(attendanceRecords)
      .set({
        reviewedBy: operator.id,
        reviewedByName: operator.name,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(attendanceRecords.id, record.id))
      .returning();
    if (!updated) throw new Error("复核失败");

    await recordOperationLogTx(tx, {
      storeId: record.storeId,
      action: "ATTENDANCE_CHANGE",
      targetType: "ATTENDANCE",
      targetId: record.id,
      targetLabel: `${dto.employeeId} ${record.workDate} 复核（${dto.status}）`,
      before: { reviewedBy: null, reviewedAt: null, status: dto.status },
      after: {
        reviewedBy: operator.id,
        reviewedByName: operator.name,
        reviewedAt: now.toISOString(),
      },
      reason: "店长复核异常打卡",
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return updated;
  });

  // 复核结果通知本人（操作者给自己复核不通知）
  await notifyEmployees({
    employeeIds: [record.employeeId],
    type: "ATTENDANCE_REVIEWED",
    title: "考勤异常已复核",
    body: `${record.workDate} 的考勤记录已由 ${operator.name} 复核`,
    data: { route: "/attendance" },
    excludeEmployeeId: operator.id,
  });

  return toDto(saved, storeName, now);
}
