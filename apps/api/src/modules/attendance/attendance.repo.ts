/**
 * attendance 数据访问：按（员工 × 日）读一条、按区间读多条、写上班卡 / 落下班卡。
 * 唯一键 (employee_id, work_date) 是「一天一对卡」的物理保证：
 * 并发双击打卡时第二次 insert 会冲突，由 service 转成「今天已经打过上班卡」。
 */
import { and, asc, between, eq } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import {
  attendanceRecords,
  type AttendanceRecordRow,
  type NewAttendanceRecordRow,
} from "./attendance.table.js";

export const attendanceRepo = {
  async findByEmployeeDate(
    employeeId: string,
    workDate: string,
  ): Promise<AttendanceRecordRow | null> {
    const rows = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(eq(attendanceRecords.employeeId, employeeId), eq(attendanceRecords.workDate, workDate)),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async listByEmployeeRange(
    employeeId: string,
    from: string,
    to: string,
  ): Promise<AttendanceRecordRow[]> {
    return db
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.employeeId, employeeId),
          between(attendanceRecords.workDate, from, to),
        ),
      )
      .orderBy(asc(attendanceRecords.workDate));
  },

  /** 管理端：某门店区间内的全部考勤记录（按员工 + 日期排序，看板/汇总用） */
  async listByStoreRange(
    storeId: string,
    from: string,
    to: string,
  ): Promise<AttendanceRecordRow[]> {
    return db
      .select()
      .from(attendanceRecords)
      .where(
        and(eq(attendanceRecords.storeId, storeId), between(attendanceRecords.workDate, from, to)),
      )
      .orderBy(asc(attendanceRecords.employeeId), asc(attendanceRecords.workDate));
  },

  /** 管理端：按 id 取一条（复核时校验归属） */
  async findById(id: string): Promise<AttendanceRecordRow | null> {
    const rows = await db
      .select()
      .from(attendanceRecords)
      .where(eq(attendanceRecords.id, id))
      .limit(1);
    return rows[0] ?? null;
  },

  async insert(row: NewAttendanceRecordRow): Promise<AttendanceRecordRow> {
    const [created] = await db.insert(attendanceRecords).values(row).returning();
    if (!created) throw new Error("写入考勤记录失败");
    return created;
  },

  async updateClockOut(
    id: string,
    patch: Partial<NewAttendanceRecordRow>,
  ): Promise<AttendanceRecordRow> {
    return this.updateById(id, patch);
  },

  /** 通用更新（补卡 / 复核共用）：只更新传入的字段，updated_at 自动刷新 */
  async updateById(
    id: string,
    patch: Partial<NewAttendanceRecordRow>,
  ): Promise<AttendanceRecordRow> {
    const [updated] = await db
      .update(attendanceRecords)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(attendanceRecords.id, id))
      .returning();
    if (!updated) throw new Error("更新考勤记录失败");
    return updated;
  },
};
