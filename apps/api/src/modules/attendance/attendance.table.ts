/**
 * attendance 模块 Drizzle 表定义：员工每日考勤（一天一行，上班卡 + 下班卡同行）。
 *
 * 为什么一天一行而不是一次打卡一行：
 * - 判定迟到/早退/缺卡都以「这一天的班次」为锚，两条独立打卡行会让口径分裂（谁跟谁配对？）；
 * - 一天一对卡是本轮确认的口径（两头班分段刷卡后置），唯一键天然防重复打卡。
 */
import { sql } from "drizzle-orm";
import { geometryPoint } from "../../infra/db/columns.js";
import {
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export const attendanceRecords = pgTable(
  "attendance_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    /** 日历日 YYYY-MM-DD（按门店时区归属；pg date OID 1082 已按字符串返回） */
    workDate: date("work_date").notNull(),
    /** 当天排班快照：未排班为 null；REST_FULL 无起止时间 */
    scheduleShiftCode: varchar("schedule_shift_code", { length: 16 }),
    scheduleStartTime: varchar("schedule_start_time", { length: 5 }),
    scheduleEndTime: varchar("schedule_end_time", { length: 5 }),
    clockInAt: timestamp("clock_in_at", { withTimezone: true }),
    clockInLatitude: numeric("clock_in_latitude", { precision: 9, scale: 6 }),
    clockInLongitude: numeric("clock_in_longitude", { precision: 9, scale: 6 }),
    /** 距门店米数：门店未配置坐标时为 null（不谎报 0） */
    clockInDistance: integer("clock_in_distance"),
    clockInAccuracy: integer("clock_in_accuracy"),
    /** 上班卡位置点（WGS84，生成列）：审计与将来按区域统计用，业务值仍读经纬度 */
    clockInPoint: geometryPoint("clock_in_point").generatedAlwaysAs(
      sql`case
            when clock_in_latitude is null or clock_in_longitude is null then null
            else ST_SetSRID(ST_MakePoint(clock_in_longitude::double precision, clock_in_latitude::double precision), 4326)
          end`,
    ),
    clockInSource: varchar("clock_in_source", { length: 16 }).notNull().default("APP"),
    clockOutAt: timestamp("clock_out_at", { withTimezone: true }),
    clockOutLatitude: numeric("clock_out_latitude", { precision: 9, scale: 6 }),
    clockOutLongitude: numeric("clock_out_longitude", { precision: 9, scale: 6 }),
    clockOutDistance: integer("clock_out_distance"),
    clockOutAccuracy: integer("clock_out_accuracy"),
    clockOutPoint: geometryPoint("clock_out_point").generatedAlwaysAs(
      sql`case
            when clock_out_latitude is null or clock_out_longitude is null then null
            else ST_SetSRID(ST_MakePoint(clock_out_longitude::double precision, clock_out_latitude::double precision), 4326)
          end`,
    ),
    clockOutSource: varchar("clock_out_source", { length: 16 }),
    status: varchar("status", { length: 24 }).notNull().default("NORMAL"),
    lateMinutes: integer("late_minutes").notNull().default(0),
    earlyLeaveMinutes: integer("early_leave_minutes").notNull().default(0),
    geofenceRadius: integer("geofence_radius").notNull().default(100),
    note: varchar("note", { length: 200 }),
    /** 补卡留痕（店长管理端补卡）：谁补的、什么时候补的、为什么 */
    patchedBy: uuid("patched_by").references(() => employees.id),
    patchedByName: varchar("patched_by_name", { length: 32 }),
    patchedAt: timestamp("patched_at", { withTimezone: true }),
    patchReason: varchar("patch_reason", { length: 200 }),
    /** 复核留痕（店长确认异常打卡：未排班/休息日/未做距离校验） */
    reviewedBy: uuid("reviewed_by").references(() => employees.id),
    reviewedByName: varchar("reviewed_by_name", { length: 32 }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_attendance_records_emp_date").on(t.employeeId, t.workDate),
    index("idx_attendance_records_store_date").on(t.storeId, t.workDate),
    check(
      "chk_attendance_status",
      sql`${t.status} in ('NORMAL','LATE','EARLY_LEAVE','LATE_EARLY_LEAVE','MISSING','NOT_SCHEDULED','REST_DAY')`,
    ),
    check(
      "chk_attendance_shift",
      sql`${t.scheduleShiftCode} is null or ${t.scheduleShiftCode} in ('FULL','REST_AM','REST_PM','REST_FULL')`,
    ),
    check("chk_attendance_clock_order", sql`${t.clockOutAt} is null or ${t.clockInAt} is not null`),
    check("chk_attendance_minutes", sql`${t.lateMinutes} >= 0 and ${t.earlyLeaveMinutes} >= 0`),
  ],
);

export type AttendanceRecordRow = typeof attendanceRecords.$inferSelect;
export type NewAttendanceRecordRow = typeof attendanceRecords.$inferInsert;
