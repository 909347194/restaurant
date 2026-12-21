/**
 * stock 数据访问：采购单 / 采购明细 / 库存账面 / 库存流水。
 * 业务数据一律带 store_id，由 service 传入范围后的 storeIds 强制过滤。
 *
 * E2：只保留 service 实际使用的读方法。所有写操作（建单/审核/盘点）都在
 * service 的事务里直接用 tx 完成——事务边界内的写不该散落到 repo，避免「repo 写方法
 * 脱离事务被调用」的隐患，也消除无人调用的死代码。
 */
import { and, asc, count, desc, eq, ilike, inArray, or } from "drizzle-orm";
import type {
  ListInventoryCountsQuery,
  ListInventoryMovementsQuery,
  ListInventoryQuery,
  ListPurchasesQuery,
} from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { goods, stores } from "../store/store.table.js";
import {
  inventoryCountItems,
  inventoryCounts,
  inventoryMovements,
  inventories,
  purchaseOrderItems,
  purchaseOrders,
  type InventoryCountItemRow,
  type InventoryCountRow,
  type InventoryMovementRow,
  type InventoryRow,
  type PurchaseOrderItemRow,
  type PurchaseOrderRow,
} from "./stock.table.js";

// ---------- 采购单 ----------

export const purchaseRepo = {
  async findById(id: string): Promise<PurchaseOrderRow | null> {
    const [row] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).limit(1);
    return row ?? null;
  },

  /** 列表：按范围 storeIds 过滤（必传；空集合时调用方直接返回空，不查全部）。 */
  async list(
    storeIds: string[],
    query: ListPurchasesQuery,
  ): Promise<{ rows: Array<{ order: PurchaseOrderRow; storeName: string }>; total: number }> {
    const conditions = [inArray(purchaseOrders.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(purchaseOrders.storeId, query.storeId));
    if (query.status) conditions.push(eq(purchaseOrders.status, query.status));
    const where = and(...conditions)!;

    const rows = await db
      .select({ order: purchaseOrders, storeName: stores.name })
      .from(purchaseOrders)
      .innerJoin(stores, eq(stores.id, purchaseOrders.storeId))
      .where(where)
      .orderBy(desc(purchaseOrders.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(purchaseOrders).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  async listItems(purchaseOrderId: string): Promise<PurchaseOrderItemRow[]> {
    return db
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, purchaseOrderId))
      .orderBy(asc(purchaseOrderItems.createdAt));
  },
};

// ---------- 库存账面 ----------

export const inventoryRepo = {
  /** 台账：join goods/stores 展示名称与单位；按范围 storeIds 过滤。 */
  async list(
    storeIds: string[],
    query: ListInventoryQuery,
  ): Promise<{
    rows: Array<{ inventory: InventoryRow; goodsName: string; goodsCode: string; unit: string; storeName: string }>;
    total: number;
  }> {
    const conditions = [inArray(inventories.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(inventories.storeId, query.storeId));
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(goods.name, kw), ilike(goods.code, kw))!);
    }
    const where = and(...conditions)!;

    const rows = await db
      .select({
        inventory: inventories,
        goodsName: goods.name,
        goodsCode: goods.code,
        unit: goods.unit,
        storeName: stores.name,
      })
      .from(inventories)
      .innerJoin(goods, eq(goods.id, inventories.goodsId))
      .innerJoin(stores, eq(stores.id, inventories.storeId))
      .where(where)
      .orderBy(asc(stores.name), asc(goods.name))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db
      .select({ total: count() })
      .from(inventories)
      .innerJoin(goods, eq(goods.id, inventories.goodsId))
      .where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },
};

// ---------- 库存流水 ----------

export const inventoryMovementRepo = {
  async list(
    storeIds: string[],
    query: ListInventoryMovementsQuery,
  ): Promise<{ rows: InventoryMovementRow[]; total: number }> {
    const conditions = [inArray(inventoryMovements.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(inventoryMovements.storeId, query.storeId));
    if (query.goodsId) conditions.push(eq(inventoryMovements.goodsId, query.goodsId));
    if (query.type) conditions.push(eq(inventoryMovements.type, query.type));
    const where = and(...conditions)!;

    const rows = await db
      .select()
      .from(inventoryMovements)
      .where(where)
      .orderBy(desc(inventoryMovements.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(inventoryMovements).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },
};

// ---------- 盘点单（迁移 0047） ----------

export const inventoryCountRepo = {
  async findById(id: string): Promise<InventoryCountRow | null> {
    const [row] = await db.select().from(inventoryCounts).where(eq(inventoryCounts.id, id)).limit(1);
    return row ?? null;
  },

  async list(
    storeIds: string[],
    query: ListInventoryCountsQuery,
  ): Promise<{ rows: Array<{ count: InventoryCountRow; storeName: string }>; total: number }> {
    const conditions = [inArray(inventoryCounts.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(inventoryCounts.storeId, query.storeId));
    if (query.status) conditions.push(eq(inventoryCounts.status, query.status));
    const where = and(...conditions)!;

    const rows = await db
      .select({ count: inventoryCounts, storeName: stores.name })
      .from(inventoryCounts)
      .innerJoin(stores, eq(stores.id, inventoryCounts.storeId))
      .where(where)
      .orderBy(desc(inventoryCounts.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(inventoryCounts).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  async listItems(countId: string): Promise<InventoryCountItemRow[]> {
    return db
      .select()
      .from(inventoryCountItems)
      .where(eq(inventoryCountItems.countId, countId))
      .orderBy(asc(inventoryCountItems.goodsName));
  },
};
