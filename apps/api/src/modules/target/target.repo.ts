/**
 * target 数据访问：门店月度目标的读取与 upsert（store_id + period_month 唯一）。
 * 数据范围由 service 用 store.scope 解析后传入 storeIds；repo 不自行放宽范围。
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import { storeTargets, type StoreTargetRow } from "./target.table.js";

export interface StoreTargetListRow extends StoreTargetRow {
  storeName: string;
}

export const targetRepo = {
  async listByMonth(month: string, storeIds: string[]): Promise<StoreTargetListRow[]> {
    if (storeIds.length === 0) return [];
    return db
      .select({
        id: storeTargets.id,
        storeId: storeTargets.storeId,
        storeName: stores.name,
        periodMonth: storeTargets.periodMonth,
        revenueTarget: storeTargets.revenueTarget,
        foodCostRateTarget: storeTargets.foodCostRateTarget,
        laborRateTarget: storeTargets.laborRateTarget,
        netProfitTarget: storeTargets.netProfitTarget,
        updatedBy: storeTargets.updatedBy,
        updatedByName: storeTargets.updatedByName,
        createdAt: storeTargets.createdAt,
        updatedAt: storeTargets.updatedAt,
      })
      .from(storeTargets)
      .innerJoin(stores, eq(stores.id, storeTargets.storeId))
      .where(and(eq(storeTargets.periodMonth, month), inArray(storeTargets.storeId, storeIds)))
      .orderBy(asc(stores.name));
  },

  async findById(id: string): Promise<StoreTargetRow | null> {
    const [row] = await db.select().from(storeTargets).where(eq(storeTargets.id, id)).limit(1);
    return row ?? null;
  },

  /** 按 (storeId, month) upsert：已存在则覆盖目标与更新人，不存在则新建。 */
  async upsert(values: {
    storeId: string;
    month: string;
    revenueTarget: string;
    foodCostRateTarget: string | null;
    laborRateTarget: string | null;
    netProfitTarget: string | null;
    updatedBy: string;
    updatedByName: string;
  }): Promise<StoreTargetRow> {
    const [row] = await db
      .insert(storeTargets)
      .values({
        storeId: values.storeId,
        periodMonth: values.month,
        revenueTarget: values.revenueTarget,
        foodCostRateTarget: values.foodCostRateTarget,
        laborRateTarget: values.laborRateTarget,
        netProfitTarget: values.netProfitTarget,
        updatedBy: values.updatedBy,
        updatedByName: values.updatedByName,
      })
      .onConflictDoUpdate({
        target: [storeTargets.storeId, storeTargets.periodMonth],
        set: {
          revenueTarget: values.revenueTarget,
          foodCostRateTarget: values.foodCostRateTarget,
          laborRateTarget: values.laborRateTarget,
          netProfitTarget: values.netProfitTarget,
          updatedBy: values.updatedBy,
          updatedByName: values.updatedByName,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row!;
  },

  async remove(id: string): Promise<boolean> {
    const rows = await db
      .delete(storeTargets)
      .where(eq(storeTargets.id, id))
      .returning({ id: storeTargets.id });
    return rows.length > 0;
  },
};