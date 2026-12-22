/**
 * 排班与休息安排业务规则。
 *
 * 口径（用户 2026-12-21 确认）：
 * - 按天排班：正常上班都是「全天 FULL」；休息分「休上午 REST_AM / 休下午 REST_PM / 休一天 REST_FULL」
 *   （休一天 = 管理者直接排休），每人每天最多一条；没有行 = 未排班；
 * - 读本人：任何登录员工只能读自己的排班（employeeId 只取当前登录者，不接受客户端传人）；
 * - 读/写门店排班：功能权限 schedule:manage（店长 / 厨师长；副厨师长经继承）+ 门店数据范围可写；
 * - 只能给「本店在职员工」排班（与门店群同一成员口径：挂门店或挂门店组织节点）；
 * - 在岗区间取 shared 模板快照落库（全天 09:30–21:30；休上午只上下午段；休下午只上上午段）；「休一天」不带时间；
 * - 批量写入整批成功或整批失败，写操作登记操作日志（SCHEDULE_CHANGE）。
 */
import {
  ERROR_CODES,
  SCHEDULE_SHIFT_TEMPLATES,
  type MyScheduleQuery,
  type MyScheduleResponse,
  type PermissionCode,
  type ScheduleBatchUpsertInput,
  type ScheduleBatchUpsertResponse,
  type ScheduleEntry,
  type ScheduleShiftCode,
  type StoreScheduleQuery,
  type StoreScheduleResponse,
} from "@restaurant/shared";
import { PERMISSIONS } from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.service.js";
import { notifyEmployees } from "../notification/notification.service.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { storeRepo } from "../store/store.repo.js";
import {
  assertPermission,
  assertStoreInScope,
  requireWritable,
  resolveStoreScope,
} from "../store/store.scope.js";
import { scheduleRepo, type ScheduleWriteRow } from "./schedule.repo.js";
import type { EmployeeScheduleRow } from "./schedule.table.js";

function toDto(row: EmployeeScheduleRow): ScheduleEntry {
  return {
    id: row.id,
    storeId: row.storeId,
    employeeId: row.employeeId,
    workDate: row.workDate,
    shiftCode: row.shiftCode as ScheduleShiftCode,
    startTime: row.startTime,
    endTime: row.endTime,
    note: row.note,
    updatedByName: row.updatedByName || null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以操作排班", 403);
  }
  return { id: ctx.userId, name: state.authUser.name };
}

/** 本人的排班（当前登录者 = 员工本人；App 日历页调用） */
export async function getMySchedule(query: MyScheduleQuery): Promise<MyScheduleResponse> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const rows = await scheduleRepo.listByEmployeeRange(ctx.userId, query.from, query.to);
  return { from: query.from, to: query.to, entries: rows.map(toDto) };
}

/** 门店排班管理视图：本店在职员工名单 + 区间内排班（管理者日历页调用） */
export async function getStoreSchedule(query: StoreScheduleQuery): Promise<StoreScheduleResponse> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, query.storeId);
  assertPermission("无排班管理权限", PERMISSIONS.SCHEDULE_MANAGE);
  const store = await storeRepo.findById(query.storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  const [employees, rows] = await Promise.all([
    scheduleRepo.listActiveRoster(query.storeId, store.orgUnitId),
    scheduleRepo.listByStoreRange(query.storeId, query.from, query.to),
  ]);
  return {
    storeId: query.storeId,
    from: query.from,
    to: query.to,
    employees,
    entries: rows.map(toDto),
  };
}

/**
 * 批量写排班（整批事务）：entries[i].shiftCode=null → 清空该天（未排）；否则按模板快照 upsert。
 * 校验：数据范围可写、持 schedule:manage、目标员工均为本店在职员工、同一（员工 × 日期）不得重复出现。
 */
export async function batchUpsertSchedules(
  input: ScheduleBatchUpsertInput,
): Promise<ScheduleBatchUpsertResponse> {
  const operator = await currentOperator();
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  requireWritable(scope);
  assertPermission("无排班管理权限", PERMISSIONS.SCHEDULE_MANAGE);
  const store = await storeRepo.findById(input.storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  const roster = await scheduleRepo.listActiveRoster(input.storeId, store.orgUnitId);
  const rosterIds = new Set(roster.map((member) => member.id));

  const seen = new Set<string>();
  for (const entry of input.entries) {
    const key = `${entry.employeeId}:${entry.workDate}`;
    if (seen.has(key)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `同一员工同一天只能排一条（${entry.workDate} 重复）`,
        400,
      );
    }
    seen.add(key);
    if (!rosterIds.has(entry.employeeId)) {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "只能为本店在职员工排班", 403);
    }
  }

  const rows: ScheduleWriteRow[] = input.entries.map((entry) => {
    if (entry.shiftCode === null) {
      return {
        employeeId: entry.employeeId,
        workDate: entry.workDate,
        shiftCode: "CLEAR",
        startTime: null,
        endTime: null,
        note: null,
      };
    }
    const template = SCHEDULE_SHIFT_TEMPLATES[entry.shiftCode];
    return {
      employeeId: entry.employeeId,
      workDate: entry.workDate,
      shiftCode: entry.shiftCode,
      startTime: template?.startTime ?? null,
      endTime: template?.endTime ?? null,
      note: entry.note?.trim() ? entry.note.trim() : null,
    };
  });

  const dates = input.entries.map((entry) => entry.workDate).sort();
  const from = dates[0]!;
  const to = dates[dates.length - 1]!;

  // 写前快照：用于算「谁哪几天的排班真的变了」，只通知被改动的人（未变的行不打扰）
  const beforeRows = await scheduleRepo.listByKeys(
    input.entries.map((entry) => ({ employeeId: entry.employeeId, workDate: entry.workDate })),
  );
  const beforeByKey = new Map(
    beforeRows.map((row) => [`${row.employeeId}:${row.workDate}`, row] as const),
  );

  await db.transaction(async (tx) => {
    await scheduleRepo.applyBatchInTx(tx, rows, {
      storeId: input.storeId,
      operatorId: operator.id,
      operatorName: operator.name,
    });
    await recordOperationLogTx(tx, {
      storeId: input.storeId,
      action: "SCHEDULE_CHANGE",
      targetType: "SCHEDULE",
      targetId: input.storeId,
      targetLabel: `${store.name} 排班变更`,
      before: null,
      after: {
        from,
        to,
        total: input.entries.length,
        restFull: input.entries.filter((entry) => entry.shiftCode === "REST_FULL").length,
        restHalf: input.entries.filter(
          (entry) => entry.shiftCode === "REST_AM" || entry.shiftCode === "REST_PM",
        ).length,
        cleared: input.entries.filter((entry) => entry.shiftCode === null).length,
      },
      reason: null,
      operatorId: operator.id,
      operatorName: operator.name,
    });
  });

  const saved = await scheduleRepo.listByKeys(
    input.entries.map((entry) => ({ employeeId: entry.employeeId, workDate: entry.workDate })),
  );

  // 排班变动通知：按员工汇总被改动（新增 / 换班次 / 清空 / 备注变化）的日期，操作者本人不通知自己
  const changedDatesByEmployee = new Map<string, string[]>();
  for (const entry of input.entries) {
    const before = beforeByKey.get(`${entry.employeeId}:${entry.workDate}`);
    const beforeShift = before?.shiftCode ?? null;
    const beforeNote = before?.note ?? null;
    const nextShift = entry.shiftCode ?? null;
    const nextNote = entry.shiftCode !== null && entry.note?.trim() ? entry.note.trim() : null;
    if (beforeShift === nextShift && beforeNote === nextNote) continue;
    const list = changedDatesByEmployee.get(entry.employeeId);
    if (list) list.push(entry.workDate);
    else changedDatesByEmployee.set(entry.employeeId, [entry.workDate]);
  }
  for (const [employeeId, employeeDates] of changedDatesByEmployee) {
    const sorted = [...employeeDates].sort();
    const label = sorted.slice(0, 3).map((d) => d.slice(5)).join("、");
    const suffix = sorted.length > 3 ? ` 等 ${sorted.length} 天` : "";
    await notifyEmployees({
      employeeIds: [employeeId],
      type: "SCHEDULE_CHANGED",
      title: "排班有变动",
      body: `${label}${suffix} 排班已调整，点开查看最新安排`,
      data: { route: "/schedule" },
      excludeEmployeeId: operator.id,
    });
  }

  return { entries: saved.map(toDto) };
}

/** 供其他模块（考勤 M4）复用的权限码常量，避免各处硬编码字符串 */
export const SCHEDULE_MANAGE_PERMISSION: PermissionCode = PERMISSIONS.SCHEDULE_MANAGE;
