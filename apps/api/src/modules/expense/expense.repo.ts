/**
 * expense 数据访问：期间费用 CRUD + 报表聚合（按门店 / 按分类）。
 * 数据范围由 service 用 store.scope 解析后传入 storeIds；repo 不自行放宽范围。
 */
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { ExpenseCategory } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import { expenses, type ExpenseRow } from "./expense.table.js";

export interface ExpenseListRow extends ExpenseRow {
  storeName: string;
}

export interface ExpenseAggregateRow {
  storeId: string;
  amount: string;
}

export const expenseRepo = {
  async list(params: {
    from: string;
    to: string;
    storeIds: string[];
    category?: ExpenseCategory;
  }): Promise<ExpenseListRow[]> {
    if (params.storeIds.length === 0) return [];
    const conditions = [
      gte(expenses.incurredOn, params.from),
      lte(expenses.incurredOn, params.to),
      inArray(expenses.storeId, params.storeIds),
    ];
    if (params.category) conditions.push(eq(expenses.category, params.category));
    return db
      .select({
        id: expenses.id,
        storeId: expenses.storeId,
        storeName: stores.name,
        category: expenses.category,
        amount: expenses.amount,
        incurredOn: expenses.incurredOn,
        note: expenses.note,
        createdBy: expenses.createdBy,
        createdByName: expenses.createdByName,
        createdAt: expenses.createdAt,
        updatedAt: expenses.updatedAt,
      })
      .from(expenses)
      .innerJoin(stores, eq(stores.id, expenses.storeId))
      .where(and(...conditions))
      .orderBy(desc(expenses.incurredOn), desc(expenses.createdAt), asc(stores.name));
  },

  /** 按门店汇总期间费用（成本报表净利润口径用）：金额由 PG numeric 计算，字符串回传。 */
  async sumByStore(params: {
    from: string;
    to: string;
    storeIds: string[];
  }): Promise<ExpenseAggregateRow[]> {
    if (params.storeIds.length === 0) return [];
    const result = await db.execute(sql`
      select store_id as "storeId", round(coalesce(sum(amount), 0), 2)::text as "amount"
      from expenses
      where incurred_on >= ${params.from}::date and incurred_on <= ${params.to}::date
        and store_id in (${sql.join(
          params.storeIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      group by store_id
    `);
    return (result as unknown as { rows: ExpenseAggregateRow[] }).rows;
  },

  async sumByCategory(params: {
    from: string;
    to: string;
    storeIds: string[];
  }): Promise<{ category: string; amount: string }[]> {
    if (params.storeIds.length === 0) return [];
    const result = await db.execute(sql`
      select category, round(coalesce(sum(amount), 0), 2)::text as "amount"
      from expenses
      where incurred_on >= ${params.from}::date and incurred_on <= ${params.to}::date
        and store_id in (${sql.join(
          params.storeIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      group by category
    `);
    return (result as unknown as { rows: { category: string; amount: string }[] }).rows;
  },

  async findById(id: string): Promise<ExpenseRow | null> {
    const [row] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
    return row ?? null;
  },

  async insert(values: typeof expenses.$inferInsert): Promise<ExpenseRow> {
    const [row] = await db.insert(expenses).values(values).returning();
    return row!;
  },

  async update(id: string, patch: Partial<typeof expenses.$inferInsert>): Promise<ExpenseRow | null> {
    const [row] = await db
      .update(expenses)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(expenses.id, id))
      .returning();
    return row ?? null;
  },

  async remove(id: string): Promise<boolean> {
    const rows = await db.delete(expenses).where(eq(expenses.id, id)).returning({ id: expenses.id });
    return rows.length > 0;
  },
};