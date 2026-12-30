/**
 * schedule 数据访问：按人/按店读排班、读本店在职名单、批量 upsert / 清空。
 * 唯一键 (employee_id, work_date)：同一天重复写排班走 ON CONFLICT DO UPDATE，不产生第二行。
 */
import { and, asc, between, eq, inArray, or } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { employeeSchedules, type EmployeeScheduleRow } from "./schedule.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface ScheduleWriteRow {
  employeeId: string;
  workDate: string;
  shiftCode: string;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
}

export interface ScheduleWriteMeta {
  storeId: string;
  operatorId: string;
  operatorName: string;
}

export interface StoreRosterMember {
  id: string;
  name: string;
  employeeNo: string;
  roles: string[];
  /** 入职日期 YYYY-MM-DD：考勤默认上班推导不会把入职前的日期算缺卡 */
  hireDate: string;
}

export const scheduleRepo = {
  /** 本人排班：按日期区间（含端点），日期正序 */
  async listByEmployeeRange(
    employeeId: string,
    from: string,
    to: string,
  ): Promise<EmployeeScheduleRow[]> {
    return db
      .select()
      .from(employeeSchedules)
      .where(
        and(
          eq(employeeSchedules.employeeId, employeeId),
          between(employeeSchedules.workDate, from, to),
        ),
      )
      .orderBy(asc(employeeSchedules.workDate));
  },

  /** 门店排班：按门店 + 日期区间，日期正序 / 员工正序（批量写入后取回真实行） */
  async listByStoreRange(
    storeId: string,
    from: string,
    to: string,
  ): Promise<EmployeeScheduleRow[]> {
    return db
      .select()
      .from(employeeSchedules)
      .where(
        and(eq(employeeSchedules.storeId, storeId), between(employeeSchedules.workDate, from, to)),
      )
      .orderBy(asc(employeeSchedules.workDate), asc(employeeSchedules.employeeId));
  },

  /** 本店在职员工名单：挂具体门店（storeId）或挂门店组织节点（orgUnitId）均算本店员工（与门店群同口径） */
  async listActiveRoster(storeId: string, storeOrgUnitId: string): Promise<StoreRosterMember[]> {
    const rows = await db
      .select({
        id: employees.id,
        name: employees.name,
        employeeNo: employees.employeeNo,
        roles: employees.roles,
        hireDate: employees.hireDate,
      })
      .from(employees)
      .where(
        and(
          eq(employees.status, "ACTIVE"),
          or(eq(employees.storeId, storeId), eq(employees.orgUnitId, storeOrgUnitId)),
        ),
      )
      .orderBy(asc(employees.employeeNo));
    return rows;
  },

  /**
   * 批量写排班（事务内）：shiftCode 为 CLEAR 的行删除（恢复默认上班），其余 upsert。
   * 提交即整条覆盖（note 未传则写 NULL）；同一天已存在行时把 store_id 更新为本次门店（员工调店场景）。
   */
  async applyBatchInTx(
    tx: DbTx,
    rows: readonly ScheduleWriteRow[],
    meta: ScheduleWriteMeta,
  ): Promise<void> {
    for (const row of rows) {
      if (row.shiftCode === "CLEAR") {
        await tx
          .delete(employeeSchedules)
          .where(
            and(
              eq(employeeSchedules.employeeId, row.employeeId),
              eq(employeeSchedules.workDate, row.workDate),
            ),
          );
        continue;
      }
      await tx
        .insert(employeeSchedules)
        .values({
          storeId: meta.storeId,
          employeeId: row.employeeId,
          workDate: row.workDate,
          shiftCode: row.shiftCode,
          startTime: row.startTime,
          endTime: row.endTime,
          note: row.note,
          createdBy: meta.operatorId,
          updatedBy: meta.operatorId,
          updatedByName: meta.operatorName,
        })
        .onConflictDoUpdate({
          target: [employeeSchedules.employeeId, employeeSchedules.workDate],
          set: {
            storeId: meta.storeId,
            shiftCode: row.shiftCode,
            startTime: row.startTime,
            endTime: row.endTime,
            note: row.note,
            updatedBy: meta.operatorId,
            updatedByName: meta.operatorName,
            updatedAt: new Date(),
          },
        });
    }
  },

  /** 按（员工 × 日期）精确取回落库后的行（返回顺序与入参无关，由调用方按 key 重排） */
  async listByKeys(
    keys: readonly { employeeId: string; workDate: string }[],
  ): Promise<EmployeeScheduleRow[]> {
    if (keys.length === 0) return [];
    const employeeIds = [...new Set(keys.map((k) => k.employeeId))];
    const dates = [...new Set(keys.map((k) => k.workDate))];
    const from = dates.reduce((a, b) => (a < b ? a : b));
    const to = dates.reduce((a, b) => (a > b ? a : b));
    const rows = await db
      .select()
      .from(employeeSchedules)
      .where(
        and(
          inArray(employeeSchedules.employeeId, employeeIds),
          between(employeeSchedules.workDate, from, to),
        ),
      );
    return rows.filter((row) =>
      keys.some((k) => k.employeeId === row.employeeId && k.workDate === row.workDate),
    );
  },
};
