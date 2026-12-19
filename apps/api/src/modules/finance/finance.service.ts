/**
 * 薪资核算业务逻辑：按门店汇总在职员工月薪。
 * 权限：财务/超管跨店只读（route 层控制）；复用 store.scope 约束数据范围。
 * 只输出非敏感字段，银行卡号不进报表。
 */
import type { PayrollQuery, PayrollReport } from "@restaurant/shared";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { financeRepo } from "./finance.repo.js";

const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
/** 无门店归属（总部）员工的分组哨兵值，避免 null 污染 string 契约。 */
const UNASSIGNED = "UNASSIGNED";
const UNASSIGNED_NAME = "总部 / 未分配";

export async function getPayrollReport(query: PayrollQuery): Promise<PayrollReport> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const includeUnassigned = !query.storeId; // 跨店汇总带上总部员工；指定单店严格只查该店

  const rows = await financeRepo.listActivePayroll(storeIds, includeUnassigned);

  // 按门店汇总；无归属员工归到总部组
  const byStore = new Map<string, { storeId: string; storeName: string; employeeCount: number; monthlySalaryTotal: number }>();
  for (const r of rows) {
    const key = r.storeId ?? UNASSIGNED;
    const name = r.storeName ?? UNASSIGNED_NAME;
    const acc = byStore.get(key) ?? { storeId: key, storeName: name, employeeCount: 0, monthlySalaryTotal: 0 };
    acc.employeeCount += 1;
    acc.monthlySalaryTotal += Number(r.monthlySalary);
    byStore.set(key, acc);
  }

  const employees = rows.map((r) => ({
    employeeId: r.employeeId,
    employeeNo: r.employeeNo,
    name: r.name,
    storeId: r.storeId,
    storeName: r.storeName ?? UNASSIGNED_NAME,
    monthlySalary: money(Number(r.monthlySalary)),
  }));

  return {
    totalEmployees: rows.length,
    totalMonthlySalary: money(rows.reduce((sum, r) => sum + Number(r.monthlySalary), 0)),
    byStore: [...byStore.values()].map((s) => ({
      ...s,
      monthlySalaryTotal: money(s.monthlySalaryTotal),
    })),
    employees,
  };
}
