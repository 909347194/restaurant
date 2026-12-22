/** dish 模块数据访问：品牌层档案按 goodsId 存取；门店层按 (storeId, goodsId) 存取。 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type {
  DishProfile,
  StoreDishProfile,
  UpsertDishProfileInput,
  UpsertStoreDishProfileInput,
} from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import {
  dishProfiles,
  storeDishProfiles,
  type DishProfileRow,
  type StoreDishProfileRow,
} from "./dish.table.js";

function toDishProfile(row: DishProfileRow): DishProfile {
  return {
    goodsId: row.goodsId,
    ...(row.data as UpsertDishProfileInput),
    maintainerId: row.maintainerId,
    reviewerId: row.reviewerId,
    reviewStatus: row.reviewStatus as DishProfile["reviewStatus"],
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStoreDishProfile(row: StoreDishProfileRow): StoreDishProfile {
  // 兼容 0050 之前残留的旧 JSONB 键：spec 转为出品口径说明，unit 与 goods.unit 重复故丢弃
  const raw = row.data as Record<string, unknown>;
  const { spec, unit: _unit, portionNote, ...rest } = raw;
  const normalized: UpsertStoreDishProfileInput = {
    ...rest,
    portionNote: (portionNote ?? spec ?? null) as UpsertStoreDishProfileInput["portionNote"],
  } as UpsertStoreDishProfileInput;
  return {
    storeId: row.storeId,
    goodsId: row.goodsId,
    ...normalized,
    maintainerId: row.maintainerId,
    reviewerId: row.reviewerId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const dishRepo = {
  async findBrand(goodsId: string): Promise<DishProfile | null> {
    const [row] = await db.select().from(dishProfiles).where(eq(dishProfiles.goodsId, goodsId));
    return row ? toDishProfile(row) : null;
  },

  /** 新建或覆盖品牌层档案数据（审核状态/版本由调用方控制）。 */
  async upsertBrand(
    goodsId: string,
    data: UpsertDishProfileInput,
    maintainerId: string | null,
  ): Promise<DishProfile> {
    const now = new Date();
    const [row] = await db
      .insert(dishProfiles)
      .values({
        goodsId,
        data,
        reviewStatus: "DRAFT",
        version: 1,
        maintainerId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: dishProfiles.goodsId,
        set: {
          data,
          reviewStatus: "DRAFT",
          maintainerId,
          version: sql`${dishProfiles.version} + 1`,
          updatedAt: now,
        },
      })
      .returning();
    if (!row) throw new Error("写入品牌层档案失败");
    return toDishProfile(row);
  },

  async setBrandReview(
    goodsId: string,
    status: DishProfile["reviewStatus"],
    reviewerId: string | null,
  ): Promise<DishProfile | null> {
    const [row] = await db
      .update(dishProfiles)
      .set({ reviewStatus: status, reviewerId, updatedAt: new Date() })
      .where(eq(dishProfiles.goodsId, goodsId))
      .returning();
    return row ? toDishProfile(row) : null;
  },

  async listPublishedBrandGoodsIds(): Promise<string[]> {
    const rows = await db
      .select({ goodsId: dishProfiles.goodsId })
      .from(dishProfiles)
      .where(eq(dishProfiles.reviewStatus, "PUBLISHED"));
    return rows.map((r) => r.goodsId);
  },

  async findStore(storeId: string, goodsId: string): Promise<StoreDishProfile | null> {
    const [row] = await db
      .select()
      .from(storeDishProfiles)
      .where(and(eq(storeDishProfiles.storeId, storeId), eq(storeDishProfiles.goodsId, goodsId)));
    return row ? toStoreDishProfile(row) : null;
  },

  async listStoreByGoods(storeId: string, goodsIds: string[]): Promise<StoreDishProfile[]> {
    if (goodsIds.length === 0) return [];
    const rows = await db
      .select()
      .from(storeDishProfiles)
      .where(
        and(
          eq(storeDishProfiles.storeId, storeId),
          inArray(storeDishProfiles.goodsId, goodsIds),
        ),
      );
    return rows.map(toStoreDishProfile);
  },

  async upsertStore(
    storeId: string,
    goodsId: string,
    data: UpsertStoreDishProfileInput,
    maintainerId: string | null,
  ): Promise<StoreDishProfile> {
    const now = new Date();
    const [row] = await db
      .insert(storeDishProfiles)
      .values({
        storeId,
        goodsId,
        data,
        version: 1,
        maintainerId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [storeDishProfiles.storeId, storeDishProfiles.goodsId],
        set: {
          data,
          maintainerId,
          version: sql`${storeDishProfiles.version} + 1`,
          updatedAt: now,
        },
      })
      .returning();
    if (!row) throw new Error("写入门店层档案失败");
    return toStoreDishProfile(row);
  },
};
