/**
 * payroll 数据访问：本人工资单（按员工 × 月）与明细项。
 * 所有查询都以 employee_id 为第一条件——员工端永远只能命中自己的行（service 亦不接受客户端传人）。
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import {
  payrollStatementItems,
  payrollStatements,
  type PayrollStatementItemRow,
  type PayrollStatementRow,
} from "./payroll.table.js";

export const payrollRepo = {
  /** 本人某月工资单（唯一键 employee_id + period_month） */
  async findByEmployeeMonth(
    employeeId: string,
    month: string,
  ): Promise<PayrollStatementRow | null> {
    const [row] = await db
      .select()
      .from(payrollStatements)
      .where(
        and(eq(payrollStatements.employeeId, employeeId), eq(payrollStatements.periodMonth, month)),
      )
      .limit(1);
    return row ?? null;
  },

  /** 本人最近一个有工资单的月份（不带 month 时默认展示） */
  async findLatestByEmployee(employeeId: string): Promise<PayrollStatementRow | null> {
    const [row] = await db
      .select()
      .from(payrollStatements)
      .where(eq(payrollStatements.employeeId, employeeId))
      .orderBy(desc(payrollStatements.periodMonth))
      .limit(1);
    return row ?? null;
  },

  /** 本人有工资单的月份，倒序（App 翻月份用） */
  async listMonthsByEmployee(employeeId: string, limit: number): Promise<string[]> {
    const rows = await db
      .select({ month: payrollStatements.periodMonth })
      .from(payrollStatements)
      .where(eq(payrollStatements.employeeId, employeeId))
      .orderBy(desc(payrollStatements.periodMonth))
      .limit(limit);
    return rows.map((row) => row.month);
  },

  /** 一批工资单的明细项（按科目顺序） */
  async listItemsByStatements(statementIds: readonly string[]): Promise<PayrollStatementItemRow[]> {
    if (statementIds.length === 0) return [];
    return db
      .select()
      .from(payrollStatementItems)
      .where(inArray(payrollStatementItems.statementId, [...statementIds]))
      .orderBy(asc(payrollStatementItems.statementId), asc(payrollStatementItems.sortOrder));
  },
};
