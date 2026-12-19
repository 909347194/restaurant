/**
 * 薪资数据访问：查在职员工月薪 + 门店名，按门店汇总。
 * 只取 name/employeeNo/monthlySalary/storeId 等非敏感列，绝不 select *（银行卡等字段不外泄）。
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { stores } from "../store/store.table.js";

export interface PayrollRow {
  employeeId: string;
  employeeNo: string;
  name: string;
  storeId: string | null;
  storeName: string | null;
  monthlySalary: string;
}

export const financeRepo = {
  /**
   * 在职员工薪资明细：status=ACTIVE 且未离职（left_date 为空）。
   * storeIds 由 service 的数据范围传入；空集合直接返回空，不查全部。
   * includeUnassigned：跨店查看(true)时带上总部无门店归属员工；指定单店(false)时严格只返回该店。
   */
  async listActivePayroll(storeIds: string[], includeUnassigned: boolean): Promise<PayrollRow[]> {
    if (storeIds.length === 0) return [];
    const storeFilter = includeUnassigned
      ? or(isNull(employees.storeId), inArray(employees.storeId, storeIds))
      : inArray(employees.storeId, storeIds);
    return db
      .select({
        employeeId: employees.id,
        employeeNo: employees.employeeNo,
        name: employees.name,
        storeId: employees.storeId,
        storeName: stores.name,
        monthlySalary: employees.monthlySalary,
      })
      .from(employees)
      .leftJoin(stores, eq(employees.storeId, stores.id))
      .where(and(eq(employees.status, "ACTIVE"), isNull(employees.leftDate), storeFilter))
      .orderBy(sql`${employees.storeId} nulls last, ${employees.employeeNo}`);
  },
};
