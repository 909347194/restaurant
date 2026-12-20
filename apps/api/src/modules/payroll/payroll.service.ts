/**
 * 工资条业务规则（员工端只读本人）。
 *
 * 口径（用户 2026-12-21 确认）：
 * - 一名员工一个月最多一条工资单，员工只能看自己的（employeeId 只取当前登录者）；
 * - 应发项累加、扣款项累减，实发净额由服务端下发，客户端不自行加减；
 * - 不带 month 时默认最近一个有工资单的月份；同时返回近 12 个有工资单的月份供翻页；
 * - 查不到工资单不是错误：返回 statement=null（App 显示「本月工资条还没出」），不暴露他人是否存在。
 */
import {
  ERROR_CODES,
  PAYROLL_MONTH_HISTORY_LIMIT,
  type MyPayrollQuery,
  type MyPayrollResponse,
  type PayrollItem,
  type PayrollStatement,
  type PayrollStatementStatus,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import type { PayrollStatementRow } from "./payroll.table.js";
import { payrollRepo } from "./payroll.repo.js";

/** 东八区「当前月」：工资单归属月与 App 默认展示月一致 */
export function currentPayrollMonth(now: Date = new Date()): string {
  const cn = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return `${cn.getUTCFullYear()}-${String(cn.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** NUMERIC 以字符串返回 → number；保留两位（后端四舍五入，前端只做展示格式化） */
function toAmount(value: string | number | null): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function toStatement(row: PayrollStatementRow, items: PayrollItem[]): PayrollStatement {
  return {
    id: row.id,
    month: row.periodMonth,
    status: row.status as PayrollStatementStatus,
    grossAmount: toAmount(row.grossAmount),
    deductionAmount: toAmount(row.deductionAmount),
    netAmount: toAmount(row.netAmount),
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    note: row.note ?? null,
    items,
  };
}

/** 本人工资条：month 缺省 = 最近有工资单的月 */
export async function getMyPayroll(query: MyPayrollQuery): Promise<MyPayrollResponse> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const employeeId = ctx.userId;

  const [months, target] = await Promise.all([
    payrollRepo.listMonthsByEmployee(employeeId, PAYROLL_MONTH_HISTORY_LIMIT),
    query.month
      ? payrollRepo.findByEmployeeMonth(employeeId, query.month)
      : payrollRepo.findLatestByEmployee(employeeId),
  ]);

  const month = target?.periodMonth ?? query.month ?? currentPayrollMonth();
  if (!target) return { month, statement: null, months };

  const itemRows = await payrollRepo.listItemsByStatements([target.id]);
  const items: PayrollItem[] = itemRows.map((row) => ({
    id: row.id,
    category: row.category,
    label: row.label,
    kind: row.kind as PayrollItem["kind"],
    amount: toAmount(row.amount),
  }));

  return { month, statement: toStatement(target, items), months };
}
