/**
 * settlement 数据访问：日结单 + 审计事件。
 * 读方法带门店范围 storeIds 强制过滤；写操作（锁定/反结）在 service 事务内直接用 tx 完成。
 */
import { and, count, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { ListSettlementsQuery } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import {
  dailySettlements,
  settlementEvents,
  type DailySettlementRow,
  type SettlementEventRow,
} from "./settlement.table.js";

export const settlementRepo = {
  async findById(id: string): Promise<DailySettlementRow | null> {
    const [row] = await db
      .select()
      .from(dailySettlements)
      .where(eq(dailySettlements.id, id))
      .limit(1);
    return row ?? null;
  },

  async findByStoreDate(storeId: string, bizDate: string): Promise<DailySettlementRow | null> {
    const [row] = await db
      .select()
      .from(dailySettlements)
      .where(
        and(
          eq(dailySettlements.storeId, storeId),
          eq(dailySettlements.bizDate, bizDate),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 列表：按范围 storeIds 过滤（必传），可选门店/日期区间/状态。 */
  async list(
    storeIds: string[],
    query: ListSettlementsQuery,
  ): Promise<{ rows: Array<{ settlement: DailySettlementRow; storeName: string }>; total: number }> {
    const conditions = [inArray(dailySettlements.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(dailySettlements.storeId, query.storeId));
    if (query.from) conditions.push(gte(dailySettlements.bizDate, query.from));
    if (query.to) conditions.push(lte(dailySettlements.bizDate, query.to));
    if (query.status) conditions.push(eq(dailySettlements.status, query.status));
    const where = and(...conditions)!;

    const rows = await db
      .select({ settlement: dailySettlements, storeName: stores.name })
      .from(dailySettlements)
      .innerJoin(stores, eq(stores.id, dailySettlements.storeId))
      .where(where)
      .orderBy(desc(dailySettlements.bizDate), desc(dailySettlements.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(dailySettlements).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  async listEvents(settlementId: string): Promise<SettlementEventRow[]> {
    return db
      .select()
      .from(settlementEvents)
      .where(eq(settlementEvents.settlementId, settlementId))
      .orderBy(desc(settlementEvents.createdAt));
  },
};
