/**
 * 期间费用（直接归属门店）：总部财务录入，按「门店 + 归属日」入账。
 * - 读：按数据范围过滤（财务白名单只看到白名单内的店）；写：仍校验门店在数据范围内。
 * - 口径：期间费用不进食材成本/库存，只在成本报表里把贡献毛利扣到「门店净利润」。
 */
import { ERROR_CODES } from "@restaurant/shared";
import type {
  CreateExpenseInput,
  Expense,
  ExpenseCategory,
  ExpenseList,
  ListExpensesQuery,
  UpdateExpenseInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { storeRepo } from "../store/store.repo.js";
import { expenseRepo, type ExpenseListRow } from "./expense.repo.js";
import type { ExpenseRow } from "./expense.table.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const toISODate = (d: Date): string =>
  new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** 缺省区间：近 30 天（含今天），与成本分析默认一致。 */
function resolveExpenseRange(query: { startDate?: string; endDate?: string }): {
  startDate: string;
  endDate: string;
} {
  const endDate = query.endDate ?? toISODate(new Date());
  const startDate = query.startDate ?? toISODate(new Date(Date.parse(`${endDate}T00:00:00Z`) - 29 * DAY_MS));
  return { startDate, endDate };
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "操作人不存在", 401);
  return { id: operator.id, name: operator.name };
}

function toExpense(row: ExpenseRow, storeName: string): Expense {
  return {
    id: row.id,
    storeId: row.storeId,
    storeName,
    category: row.category as ExpenseCategory,
    amount: Number(row.amount),
    incurredOn: row.incurredOn,
    note: row.note,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listExpenses(query: ListExpensesQuery): Promise<ExpenseList> {
  const { startDate, endDate } = resolveExpenseRange(query);
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  if (!query.storeId && scope.storeIds.length === 0) {
    return { range: { startDate, endDate }, items: [], total: 0, byCategory: [] };
  }
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const rows: ExpenseListRow[] = await expenseRepo.list({
    from: startDate,
    to: endDate,
    storeIds,
    category: query.category,
  });
  const items = rows.map((r) => toExpense(r, r.storeName));
  const total = money(items.reduce((sum, r) => sum + r.amount, 0));
  const byCategoryMap = new Map<ExpenseCategory, number>();
  for (const item of items) {
    byCategoryMap.set(item.category, money((byCategoryMap.get(item.category) ?? 0) + item.amount));
  }
  return {
    range: { startDate, endDate },
    items,
    total,
    byCategory: [...byCategoryMap].map(([category, amount]) => ({ category, amount })),
  };
}

export async function createExpense(input: CreateExpenseInput): Promise<Expense> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();
  const row = await expenseRepo.insert({
    storeId: input.storeId,
    category: input.category,
    amount: input.amount.toFixed(2),
    incurredOn: input.incurredOn,
    note: input.note ?? "",
    createdBy: operator.id,
    createdByName: operator.name,
  });
  const storeName = (await storeRepo.listByIds([input.storeId]))[0]?.name ?? "—";
  return toExpense(row, storeName);
}

export async function updateExpense(id: string, patch: UpdateExpenseInput): Promise<Expense> {
  const existing = await expenseRepo.findById(id);
  if (!existing) throw new BusinessError(ERROR_CODES.NOT_FOUND, "费用记录不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, existing.storeId);
  if (patch.storeId) assertStoreInScope(scope, patch.storeId);
  const updated = await expenseRepo.update(id, {
    ...(patch.storeId !== undefined ? { storeId: patch.storeId } : {}),
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.amount !== undefined ? { amount: patch.amount.toFixed(2) } : {}),
    ...(patch.incurredOn !== undefined ? { incurredOn: patch.incurredOn } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
  });
  if (!updated) throw new BusinessError(ERROR_CODES.NOT_FOUND, "费用记录不存在", 404);
  const storeName = (await storeRepo.listByIds([updated.storeId]))[0]?.name ?? "—";
  return toExpense(updated, storeName);
}

export async function deleteExpense(id: string): Promise<void> {
  const existing = await expenseRepo.findById(id);
  if (!existing) throw new BusinessError(ERROR_CODES.NOT_FOUND, "费用记录不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, existing.storeId);
  await expenseRepo.remove(id);
}