/**
 * payable 数据访问：供应商主数据 CRUD、应付列表/汇总、付款记录。
 * 数据范围由 service 用 store.scope 解析后传入 storeIds；repo 不自行放宽范围。
 */
import { and, count, desc, eq, gte, ilike, inArray, lte, sql, sum } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import {
  payablePayments,
  payables,
  suppliers,
  type PayablePaymentRow,
  type PayableRow,
  type SupplierRow,
} from "./payable.table.js";

export interface SupplierListRow extends SupplierRow {
  payableTotal: string;
  unpaidBalance: string;
}

export interface PayableListRow extends PayableRow {
  storeName: string;
  paidAmount: string;
}

export const payableRepo = {
  // ---------- 供应商 ----------
  async listSuppliers(params: {
    keyword?: string;
    status?: "ACTIVE" | "INACTIVE";
    offset: number;
    limit: number;
  }): Promise<{ rows: SupplierListRow[]; total: number }> {
    const conditions = [];
    if (params.keyword) conditions.push(ilike(suppliers.name, `%${params.keyword}%`));
    if (params.status) conditions.push(eq(suppliers.status, params.status));

    // 累计应付 / 未付余额：按供应商聚合（LEFT JOIN 保证没有应付的供应商也出现）
    const base = db
      .select({
        id: suppliers.id,
        name: suppliers.name,
        contactName: suppliers.contactName,
        phone: suppliers.phone,
        note: suppliers.note,
        status: suppliers.status,
        createdBy: suppliers.createdBy,
        createdByName: suppliers.createdByName,
        createdAt: suppliers.createdAt,
        updatedAt: suppliers.updatedAt,
        payableTotal: sql<string>`coalesce(sum(${payables.amount}), 0)::text`,
        unpaidBalance: sql<string>`coalesce(sum(${payables.amount}) filter (where ${payables.status} <> 'PAID'), 0)::text`,
      })
      .from(suppliers)
      .leftJoin(payables, eq(payables.supplierId, suppliers.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .groupBy(suppliers.id)
      .orderBy(desc(suppliers.status), suppliers.name)
      .limit(params.limit)
      .offset(params.offset);

    const rows = (await base) as SupplierListRow[];
    const [totalRow] = await db
      .select({ value: count() })
      .from(suppliers)
      .where(conditions.length > 0 ? and(...conditions) : undefined);
    return { rows, total: Number(totalRow?.value ?? 0) };
  },

  async findSupplierByName(name: string): Promise<SupplierRow | null> {
    const [row] = await db.select().from(suppliers).where(eq(suppliers.name, name)).limit(1);
    return row ?? null;
  },

  async findSupplierById(id: string): Promise<SupplierRow | null> {
    const [row] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
    return row ?? null;
  },

  async insertSupplier(values: typeof suppliers.$inferInsert): Promise<SupplierRow> {
    const [row] = await db.insert(suppliers).values(values).returning();
    return row!;
  },

  async updateSupplier(
    id: string,
    patch: Partial<typeof suppliers.$inferInsert>,
  ): Promise<SupplierRow | null> {
    const [row] = await db
      .update(suppliers)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(suppliers.id, id))
      .returning();
    return row ?? null;
  },

  /** 供应商维度应付小计（列表页回填，单店场景用） */
  async sumBySupplierIds(ids: string[]): Promise<Map<string, { total: string; unpaid: string }>> {
    const map = new Map<string, { total: string; unpaid: string }>();
    if (ids.length === 0) return map;
    const rows = await db.execute(sql`
      select supplier_id as "supplierId",
             round(coalesce(sum(amount), 0), 2)::text as "total",
             round(coalesce(sum(amount) filter (where status <> 'PAID'), 0), 2)::text as "unpaid"
      from payables
      where supplier_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      group by supplier_id
    `);
    for (const row of (rows as unknown as { rows: Array<{ supplierId: string; total: string; unpaid: string }> })
      .rows) {
      map.set(row.supplierId, { total: row.total, unpaid: row.unpaid });
    }
    return map;
  },

  // ---------- 应付 ----------
  async list(params: {
    from: string;
    to: string;
    storeIds: string[];
    supplierId?: string;
    status?: string;
    offset: number;
    limit: number;
  }): Promise<{ rows: PayableListRow[]; total: number }> {
    if (params.storeIds.length === 0) return { rows: [], total: 0 };
    const conditions = [
      gte(payables.bizDate, params.from),
      lte(payables.bizDate, params.to),
      inArray(payables.storeId, params.storeIds),
    ];
    if (params.supplierId) conditions.push(eq(payables.supplierId, params.supplierId));
    if (params.status) conditions.push(eq(payables.status, params.status));
    const where = and(...conditions);

    const paidSub = db
      .select({
        payableId: payablePayments.payableId,
        paid: sum(payablePayments.amount).as("paid"),
      })
      .from(payablePayments)
      .groupBy(payablePayments.payableId)
      .as("pp");

    const rows = (await db
      .select({
        id: payables.id,
        storeId: payables.storeId,
        storeName: stores.name,
        supplierId: payables.supplierId,
        supplierName: payables.supplierName,
        purchaseOrderId: payables.purchaseOrderId,
        purchaseOrderNo: payables.purchaseOrderNo,
        amount: payables.amount,
        bizDate: payables.bizDate,
        status: payables.status,
        note: payables.note,
        createdAt: payables.createdAt,
        updatedAt: payables.updatedAt,
        paidAmount: sql<string>`coalesce(${paidSub.paid}, 0)::text`,
      })
      .from(payables)
      .innerJoin(stores, eq(stores.id, payables.storeId))
      .leftJoin(paidSub, eq(paidSub.payableId, payables.id))
      .where(where)
      .orderBy(desc(payables.bizDate), desc(payables.createdAt))
      .limit(params.limit)
      .offset(params.offset)) as PayableListRow[];

    const [totalRow] = await db.select({ value: count() }).from(payables).where(where);
    return { rows, total: Number(totalRow?.value ?? 0) };
  },

  async findById(id: string): Promise<(PayableRow & { storeName: string; paidAmount: string }) | null> {
    const paidSub = db
      .select({ payableId: payablePayments.payableId, paid: sum(payablePayments.amount).as("paid") })
      .from(payablePayments)
      .groupBy(payablePayments.payableId)
      .as("pp");
    const [row] = (await db
      .select({
        id: payables.id,
        storeId: payables.storeId,
        storeName: stores.name,
        supplierId: payables.supplierId,
        supplierName: payables.supplierName,
        purchaseOrderId: payables.purchaseOrderId,
        purchaseOrderNo: payables.purchaseOrderNo,
        amount: payables.amount,
        bizDate: payables.bizDate,
        status: payables.status,
        note: payables.note,
        createdAt: payables.createdAt,
        updatedAt: payables.updatedAt,
        paidAmount: sql<string>`coalesce(${paidSub.paid}, 0)::text`,
      })
      .from(payables)
      .innerJoin(stores, eq(stores.id, payables.storeId))
      .leftJoin(paidSub, eq(paidSub.payableId, payables.id))
      .where(eq(payables.id, id))
      .limit(1)) as Array<PayableRow & { storeName: string; paidAmount: string }>;
    return row ?? null;
  },

  async findIdByPurchaseOrder(purchaseOrderId: string): Promise<string | null> {
    const [row] = await db
      .select({ id: payables.id })
      .from(payables)
      .where(eq(payables.purchaseOrderId, purchaseOrderId))
      .limit(1);
    return row?.id ?? null;
  },

  async listPayments(payableId: string): Promise<PayablePaymentRow[]> {
    return db
      .select()
      .from(payablePayments)
      .where(eq(payablePayments.payableId, payableId))
      .orderBy(desc(payablePayments.paidOn), desc(payablePayments.createdAt));
  },

  async listPaymentsInRange(params: { payableIds: string[]; from: string; to: string }) {
    if (params.payableIds.length === 0) return [];
    return db
      .select()
      .from(payablePayments)
      .where(
        and(
          inArray(payablePayments.payableId, params.payableIds),
          gte(payablePayments.paidOn, params.from),
          lte(payablePayments.paidOn, params.to),
        ),
      )
      .orderBy(desc(payablePayments.paidOn));
  },

  /** 列表页一次取回这些应付的全部付款明细（一张单通常 1~3 笔） */
  async listPaymentsFor(payableIds: string[]): Promise<PayablePaymentRow[]> {
    if (payableIds.length === 0) return [];
    return db
      .select()
      .from(payablePayments)
      .where(inArray(payablePayments.payableId, payableIds))
      .orderBy(desc(payablePayments.paidOn), desc(payablePayments.createdAt));
  },

  /** 区间内应付 ID（汇总页统计区间付款用） */
  async idsInRange(params: { from: string; to: string; storeIds: string[] }): Promise<string[]> {
    if (params.storeIds.length === 0) return [];
    const rows = await db
      .select({ id: payables.id })
      .from(payables)
      .where(
        and(
          gte(payables.bizDate, params.from),
          lte(payables.bizDate, params.to),
          inArray(payables.storeId, params.storeIds),
        ),
      );
    return rows.map((r) => r.id);
  },

  /** 区间内新增应付按门店 / 供应商聚合（汇总卡与迷你排行用） */
  async aggregateIncurred(params: {
    from: string;
    to: string;
    storeIds: string[];
  }): Promise<Array<{ storeId: string; storeName: string; amount: string; orderCount: number }>> {
    if (params.storeIds.length === 0) return [];
    const rows = await db.execute(sql`
      select p.store_id as "storeId", s.name as "storeName",
             round(coalesce(sum(p.amount), 0), 2)::text as "amount",
             count(*)::int as "orderCount"
      from payables p
      join stores s on s.id = p.store_id
      where p.biz_date >= ${params.from}::date and p.biz_date <= ${params.to}::date
        and p.store_id in (${sql.join(
          params.storeIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      group by p.store_id, s.name
      order by sum(p.amount) desc
    `);
    return (rows as unknown as {
      rows: Array<{ storeId: string; storeName: string; amount: string; orderCount: number }>;
    }).rows;
  },

  async aggregateBySupplier(params: {
    from: string;
    to: string;
    storeIds: string[];
  }): Promise<Array<{ supplierId: string | null; supplierName: string; amount: string }>> {
    if (params.storeIds.length === 0) return [];
    const rows = await db.execute(sql`
      select supplier_id as "supplierId",
             coalesce(nullif(max(supplier_name), ''), '未指定供应商') as "supplierName",
             round(coalesce(sum(amount), 0), 2)::text as "amount"
      from payables
      where biz_date >= ${params.from}::date and biz_date <= ${params.to}::date
        and store_id in (${sql.join(
          params.storeIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      group by supplier_id
      order by sum(amount) desc
    `);
    return (rows as unknown as { rows: Array<{ supplierId: string | null; supplierName: string; amount: string }> })
      .rows;
  },

  /** 未付余额（历史累计，不受区间截断）：区间内新增的 + 之前遗留的，只算 status <> PAID */
  async openBalance(params: {
    storeIds: string[];
  }): Promise<{ total: string; byStore: Map<string, string>; count: number }> {
    if (params.storeIds.length === 0) return { total: "0", byStore: new Map(), count: 0 };
    // 未付余额 = 应付金额 − 已付合计（部分付款只算差额，不能按全额算欠款）
    const rows = await db.execute(sql`
      select p.store_id as "storeId",
             round(coalesce(sum(p.amount - coalesce(pay.paid, 0)), 0), 2)::text as "amount"
      from payables p
      left join (
        select payable_id, sum(amount) as paid from payable_payments group by payable_id
      ) pay on pay.payable_id = p.id
      where p.status <> 'PAID'
        and p.store_id in (${sql.join(
          params.storeIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      group by p.store_id
    `);
    const byStore = new Map<string, string>();
    let total = 0;
    for (const row of (rows as unknown as { rows: Array<{ storeId: string; amount: string }> }).rows) {
      byStore.set(row.storeId, row.amount);
      total += Number(row.amount);
    }
    const [countRow] = await db
      .select({ value: count() })
      .from(payables)
      .where(and(sql`${payables.status} <> 'PAID'`, inArray(payables.storeId, params.storeIds)));
    return { total: total.toFixed(2), byStore, count: Number(countRow?.value ?? 0) };
  },

  async insert(values: typeof payables.$inferInsert): Promise<PayableRow> {
    const [row] = await db.insert(payables).values(values).returning();
    return row!;
  },

  async update(id: string, patch: Partial<typeof payables.$inferInsert>): Promise<PayableRow | null> {
    const [row] = await db
      .update(payables)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(payables.id, id))
      .returning();
    return row ?? null;
  },

  async insertPayment(values: typeof payablePayments.$inferInsert): Promise<PayablePaymentRow> {
    const [row] = await db.insert(payablePayments).values(values).returning();
    return row!;
  },
};
