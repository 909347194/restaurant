import { z } from "zod";
import {
  SCHEDULE_BATCH_MAX_ENTRIES,
  SCHEDULE_NOTE_MAX,
  SCHEDULE_RANGE_MAX_DAYS,
  SCHEDULE_SHIFT_CODES,
} from "../constants/schedule.js";

/**
 * 排班契约（员工 App 排班 + 排班管理页 + 考勤共用）。
 *
 * 口径：所有在职员工每天默认上班（FULL），只有休息需要安排（休上午 / 休下午 / 休全天）。
 * 读：
 * - 本人排班 `GET /api/v1/schedules/my?from=&to=`
 * - 门店排班（管理者）`GET /api/v1/schedules/store?storeId=&from=&to=` → 员工名单 + 区间内排班行
 *   （没有行 = 默认上班；历史 FULL 行也按默认上班理解）
 * 写（店长/厨师长）：`PUT /api/v1/schedules` 批量写入休息安排；shiftCode=null 或 FULL 表示恢复默认上班（删除休息行）
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 纯日期字符串 YYYY-MM-DD（按日历日理解，不带时区；与 DB 的 date 列一致） */
export const scheduleDateSchema = z
  .string()
  .regex(DATE_RE, "日期格式须为 YYYY-MM-DD")
  .refine((value) => {
    const y = Number(value.slice(0, 4));
    const m = Number(value.slice(5, 7));
    const d = Number(value.slice(8, 10));
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, "日期不存在");

function daysInclusive(from: string, to: string): number {
  const start = Date.UTC(
    Number(from.slice(0, 4)),
    Number(from.slice(5, 7)) - 1,
    Number(from.slice(8, 10)),
  );
  const end = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.floor((end - start) / 86_400_000) + 1;
}

const rangeShape = { from: scheduleDateSchema, to: scheduleDateSchema };

function refineRange<T extends { from: string; to: string }>(value: T, ctx: z.RefinementCtx): void {
  const days = daysInclusive(value.from, value.to);
  if (days < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["to"],
      message: "结束日期不能早于开始日期",
    });
    return;
  }
  if (days > SCHEDULE_RANGE_MAX_DAYS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["to"],
      message: `单次最多查询 ${SCHEDULE_RANGE_MAX_DAYS} 天`,
    });
  }
}

export const myScheduleQuerySchema = z.object(rangeShape).superRefine(refineRange);
export type MyScheduleQuery = z.infer<typeof myScheduleQuerySchema>;

export const storeScheduleQuerySchema = z
  .object({ storeId: z.string().uuid("门店 ID 须为 UUID"), ...rangeShape })
  .superRefine(refineRange);
export type StoreScheduleQuery = z.infer<typeof storeScheduleQuerySchema>;

/** 一条排班（没有行 = 默认全天上班；历史 FULL 行也按默认全天上班理解） */
export const scheduleEntrySchema = z.object({
  id: z.string(),
  storeId: z.string(),
  employeeId: z.string(),
  /** YYYY-MM-DD */
  workDate: z.string(),
  shiftCode: z.enum(SCHEDULE_SHIFT_CODES),
  /** HH:mm；REST 为 null */
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  note: z.string().nullable(),
  updatedByName: z.string().nullable(),
  updatedAt: z.string(),
});
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>;

export const myScheduleResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  entries: z.array(scheduleEntrySchema),
});
export type MyScheduleResponse = z.infer<typeof myScheduleResponseSchema>;

/** 排班管理页的员工行（只列本店在职员工） */
export const scheduleRosterEmployeeSchema = z.object({
  id: z.string(),
  name: z.string(),
  employeeNo: z.string(),
  roles: z.array(z.string()),
});
export type ScheduleRosterEmployee = z.infer<typeof scheduleRosterEmployeeSchema>;

export const storeScheduleResponseSchema = z.object({
  storeId: z.string(),
  from: z.string(),
  to: z.string(),
  employees: z.array(scheduleRosterEmployeeSchema),
  entries: z.array(scheduleEntrySchema),
});
export type StoreScheduleResponse = z.infer<typeof storeScheduleResponseSchema>;

/** 批量写排班的一条：shiftCode=null 或 FULL 表示恢复默认上班（删除休息行） */
export const scheduleBatchEntrySchema = z.object({
  employeeId: z.string().uuid("员工 ID 须为 UUID"),
  workDate: scheduleDateSchema,
  shiftCode: z.enum(SCHEDULE_SHIFT_CODES).nullable(),
  note: z
    .string()
    .trim()
    .max(SCHEDULE_NOTE_MAX, `备注最长 ${SCHEDULE_NOTE_MAX} 字`)
    .nullable()
    .optional(),
});
export type ScheduleBatchEntry = z.infer<typeof scheduleBatchEntrySchema>;

export const scheduleBatchUpsertSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  entries: z
    .array(scheduleBatchEntrySchema)
    .min(1, "至少提交一条排班")
    .max(SCHEDULE_BATCH_MAX_ENTRIES, `单次最多提交 ${SCHEDULE_BATCH_MAX_ENTRIES} 条`),
});
export type ScheduleBatchUpsertInput = z.infer<typeof scheduleBatchUpsertSchema>;

export const scheduleBatchUpsertResponseSchema = z.object({
  /** 本次落库后，受影响（员工 × 日期）的最新排班行（被清空的不会出现） */
  entries: z.array(scheduleEntrySchema),
});
export type ScheduleBatchUpsertResponse = z.infer<typeof scheduleBatchUpsertResponseSchema>;
