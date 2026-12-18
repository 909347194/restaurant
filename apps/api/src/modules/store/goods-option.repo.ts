/**
 * 商品二期数据访问：规格 SKU / 选项组 / 选项。
 * 下单校验用的批量查询也放这里，service 只做业务规则判定。
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type {
  NewGoodsSkuRow,
  NewOptionGroupRow,
  NewOptionRow,
} from "./goods-option.table.js";
import { goodsSkus, optionGroups, options } from "./goods-option.table.js";
import { db } from "../../infra/db/client.js";

export const goodsOptionRepo = {
  // ---- 规格 SKU ----
  async listSkus(goodsId: string) {
    return db
      .select()
      .from(goodsSkus)
      .where(eq(goodsSkus.goodsId, goodsId))
      .orderBy(asc(goodsSkus.sortOrder));
  },

  async findSkusByIds(ids: string[]) {
    if (ids.length === 0) return [];
    return db.select().from(goodsSkus).where(inArray(goodsSkus.id, ids));
  },

  async findSkuById(id: string) {
    const [row] = await db.select().from(goodsSkus).where(eq(goodsSkus.id, id)).limit(1);
    return row ?? null;
  },

  async insertSku(values: NewGoodsSkuRow) {
    const [row] = await db.insert(goodsSkus).values(values).returning();
    return row!;
  },

  async updateSku(id: string, patch: Partial<NewGoodsSkuRow>) {
    const [row] = await db
      .update(goodsSkus)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(goodsSkus.id, id))
      .returning();
    return row ?? null;
  },

  async deleteSku(id: string) {
    const [row] = await db.delete(goodsSkus).where(eq(goodsSkus.id, id)).returning();
    return row ?? null;
  },

  // ---- 选项组 ----
  async listGroups(goodsId: string) {
    return db
      .select()
      .from(optionGroups)
      .where(eq(optionGroups.goodsId, goodsId))
      .orderBy(asc(optionGroups.sortOrder));
  },

  async findGroupById(id: string) {
    const [row] = await db.select().from(optionGroups).where(eq(optionGroups.id, id)).limit(1);
    return row ?? null;
  },

  async insertGroup(values: NewOptionGroupRow) {
    const [row] = await db.insert(optionGroups).values(values).returning();
    return row!;
  },

  async updateGroup(id: string, patch: Partial<NewOptionGroupRow>) {
    const [row] = await db
      .update(optionGroups)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(optionGroups.id, id))
      .returning();
    return row ?? null;
  },

  async deleteGroup(id: string) {
    const [row] = await db.delete(optionGroups).where(eq(optionGroups.id, id)).returning();
    return row ?? null;
  },

  // ---- 选项 ----
  async listOptionsByGroups(groupIds: string[]) {
    if (groupIds.length === 0) return [];
    return db
      .select()
      .from(options)
      .where(inArray(options.groupId, groupIds))
      .orderBy(asc(options.sortOrder));
  },

  async findOptionsByIds(ids: string[]) {
    if (ids.length === 0) return [];
    return db.select().from(options).where(inArray(options.id, ids));
  },

  async findOptionById(id: string) {
    const [row] = await db.select().from(options).where(eq(options.id, id)).limit(1);
    return row ?? null;
  },

  async insertOption(values: NewOptionRow) {
    const [row] = await db.insert(options).values(values).returning();
    return row!;
  },

  async updateOption(id: string, patch: Partial<NewOptionRow>) {
    const [row] = await db
      .update(options)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(options.id, id))
      .returning();
    return row ?? null;
  },

  async deleteOption(id: string) {
    const [row] = await db.delete(options).where(eq(options.id, id)).returning();
    return row ?? null;
  },

  /** 下单校验：按商品查启用选项组 + 组内启用选项（一次查完，避免 N+1） */
  async listEnabledGroupsWithOptions(goodsId: string) {
    const gs = await db
      .select()
      .from(optionGroups)
      .where(and(eq(optionGroups.goodsId, goodsId), eq(optionGroups.status, "ENABLED")))
      .orderBy(asc(optionGroups.sortOrder));
    if (gs.length === 0) return [];
    const os = await this.listOptionsByGroups(gs.map((g) => g.id));
    const enabled = os.filter((o) => o.status === "ENABLED");
    return gs.map((g) => ({ group: g, options: enabled.filter((o) => o.groupId === g.id) }));
  },

  /** 下单校验：按商品查启用 SKU */
  async listEnabledSkus(goodsId: string) {
    return db
      .select()
      .from(goodsSkus)
      .where(and(eq(goodsSkus.goodsId, goodsId), eq(goodsSkus.status, "ENABLED")))
      .orderBy(asc(goodsSkus.sortOrder));
  },
};
