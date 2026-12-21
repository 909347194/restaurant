/**
 * store 数据访问：组织单元树（邻接表 + 闭包表）、门店、菜品库、门店菜品。
 * 闭包表维护：新增节点把「所有祖先 + 自己」 Cross Join 写闭包；删除节点先删子树闭包。
 */
import { and, asc, count, eq, ilike, inArray, isNotNull, or, sql } from "drizzle-orm";
import type {
  AvailableGoodsQuery,
  ListGoodsQuery,
  ListStoreGoodsQuery,
  OrgUnitStatus,
} from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import {
  categories,
  diningTables,
  goods,
  goodsScopes,
  orgClosure,
  orgUnits,
  storeGoods,
  stores,
  type CategoryRow,
  type DiningTableRow,
  type NewCategoryRow,
  type NewDiningTableRow,
  type GoodsRow,
  type GoodsScopeRow,
  type NewGoodsRow,
  type NewGoodsScopeRow,
  type NewOrgUnitRow,
  type NewStoreGoodsRow,
  type NewStoreRow,
  type OrgUnitRow,
  type StoreGoodsRow,
  type StoreRow,
} from "./store.table.js";

// ---------- 组织单元 ----------

export const orgUnitRepo = {
  async findById(id: string): Promise<OrgUnitRow | null> {
    const [row] = await db.select().from(orgUnits).where(eq(orgUnits.id, id)).limit(1);
    return row ?? null;
  },

  async findByCode(code: string): Promise<OrgUnitRow | null> {
    const [row] = await db.select().from(orgUnits).where(eq(orgUnits.code, code)).limit(1);
    return row ?? null;
  },

  async findByType(type: string): Promise<OrgUnitRow[]> {
    return db
      .select()
      .from(orgUnits)
      .where(eq(orgUnits.type, type))
      .orderBy(asc(orgUnits.sortOrder));
  },

  async list(): Promise<OrgUnitRow[]> {
    return db.select().from(orgUnits).orderBy(asc(orgUnits.sortOrder), asc(orgUnits.createdAt));
  },

  async insert(values: NewOrgUnitRow): Promise<OrgUnitRow> {
    const [row] = await db.insert(orgUnits).values(values).returning();
    if (!row) throw new Error("创建组织单元失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewOrgUnitRow>): Promise<OrgUnitRow | null> {
    const [row] = await db
      .update(orgUnits)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(orgUnits.id, id))
      .returning();
    return row ?? null;
  },

  /**
   * 新增节点后写闭包：插入 (自己,自己,0)，并把每个祖先 (a,自己,dist+1) 写入。
   * 用 raw SQL 保证原子，避免多次往返。
   */
  async insertClosureForNewNode(nodeId: string, parentId: string | null): Promise<void> {
    await db.execute(sql`
      insert into org_closure (ancestor_id, descendant_id, depth)
      select ancestor_id, ${nodeId}::uuid, depth + 1
      from org_closure
      where descendant_id = ${parentId}::uuid
      union all
      select ${nodeId}::uuid, ${nodeId}::uuid, 0
    `);
  },

  /** 请求时 O(1)：按祖先取所有后代 ID（含自身） */
  async descendantIds(ancestorId: string): Promise<string[]> {
    const rows = await db
      .select({ id: orgClosure.descendantId })
      .from(orgClosure)
      .where(eq(orgClosure.ancestorId, ancestorId));
    return rows.map((r) => r.id);
  },

  /** 请求时 O(1)：按后代（门店节点）取所有祖先 ID（含自身），用于分发授权继承 */
  async ancestorIds(descendantId: string): Promise<string[]> {
    const rows = await db
      .select({ id: orgClosure.ancestorId })
      .from(orgClosure)
      .where(eq(orgClosure.descendantId, descendantId));
    return rows.map((r) => r.id);
  },

  /** 删除节点：先按闭包删子树（含节点自身），再删节点；级联清理闭包与门店关联需谨慎 */
  async deleteSubtree(rootId: string): Promise<void> {
    // 收集子树节点 ID
    const ids = await this.descendantIds(rootId);
    if (ids.length === 0) return;
    // 删除这些组织单元（外键级联会清闭包、stores 需先处理）
    await db.delete(orgUnits).where(inArray(orgUnits.id, ids));
  },

  async subtreeByStatus(ancestorId: string, status: OrgUnitStatus): Promise<string[]> {
    const rows = await db
      .select({ id: orgClosure.descendantId })
      .from(orgClosure)
      .innerJoin(orgUnits, eq(orgUnits.id, orgClosure.descendantId))
      .where(and(eq(orgClosure.ancestorId, ancestorId), eq(orgUnits.status, status)));
    return rows.map((r) => r.id);
  },
};

// ---------- 门店 ----------

export const storeRepo = {
  async findById(id: string): Promise<StoreRow | null> {
    const [row] = await db.select().from(stores).where(eq(stores.id, id)).limit(1);
    return row ?? null;
  },

  async findByOrgUnitId(orgUnitId: string): Promise<StoreRow | null> {
    const [row] = await db.select().from(stores).where(eq(stores.orgUnitId, orgUnitId)).limit(1);
    return row ?? null;
  },

  async listByOrgUnits(orgUnitIds: string[]): Promise<StoreRow[]> {
    if (orgUnitIds.length === 0) return [];
    return db
      .select()
      .from(stores)
      .where(inArray(stores.orgUnitId, orgUnitIds))
      .orderBy(asc(stores.createdAt));
  },

  async listAll(): Promise<StoreRow[]> {
    return db.select().from(stores).orderBy(asc(stores.createdAt));
  },

  /** 是否有「在营且配置了坐标」的门店：没有时考勤无法做距离校验（如实告知，不假装通过） */
  async hasActiveWithLocation(): Promise<boolean> {
    const rows = await db
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.status, "ACTIVE"), isNotNull(stores.location)))
      .limit(1);
    return rows.length > 0;
  },

  /**
   * 距离给定坐标最近的在营门店（可选半径内）。
   *
   * PostGIS 口径：location 是 SRID 4326 的 geometry，转 geography 后
   * ST_Distance / ST_DWithin 的距离直接是「米」，不用自己算 haversine；
   * ST_DWithin 走 GIST 索引（idx_stores_location），门店多也不会退化成全表扫描。
   * 注意 ST_MakePoint 的第一个参数是经度（x），第二个是纬度（y）。
   */
  async findNearestStore(
    point: { latitude: number; longitude: number },
    maxDistanceM?: number,
  ): Promise<{ id: string; name: string; distanceMeters: number } | null> {
    const pointSql = sql`ST_SetSRID(ST_MakePoint(${point.longitude}::double precision, ${point.latitude}::double precision), 4326)::geography`;
    const distance = sql<number>`ST_Distance(${stores.location}::geography, ${pointSql})`;
    const conditions = [eq(stores.status, "ACTIVE"), isNotNull(stores.location)];
    if (maxDistanceM !== undefined) {
      conditions.push(sql`ST_DWithin(${stores.location}::geography, ${pointSql}, ${maxDistanceM})`);
    }
    const rows = await db
      .select({ id: stores.id, name: stores.name, distance: distance })
      .from(stores)
      .where(and(...conditions))
      .orderBy(distance)
      .limit(1);
    const row = rows[0];
    return row ? { id: row.id, name: row.name, distanceMeters: Number(row.distance) } : null;
  },

  async listByIds(ids: string[]): Promise<StoreRow[]> {
    if (ids.length === 0) return [];
    return db.select().from(stores).where(inArray(stores.id, ids)).orderBy(asc(stores.createdAt));
  },

  async insert(values: NewStoreRow): Promise<StoreRow> {
    const [row] = await db.insert(stores).values(values).returning();
    if (!row) throw new Error("创建门店失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewStoreRow>): Promise<StoreRow | null> {
    const [row] = await db
      .update(stores)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(stores.id, id))
      .returning();
    return row ?? null;
  },
};

// ---------- 商品分类树 ----------

export const categoryRepo = {
  async findById(id: string): Promise<CategoryRow | null> {
    const [row] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    return row ?? null;
  },

  async findByCode(code: string): Promise<CategoryRow | null> {
    const [row] = await db.select().from(categories).where(eq(categories.code, code)).limit(1);
    return row ?? null;
  },

  /** 全量分类（前端自行构树） */
  async list(): Promise<CategoryRow[]> {
    return db
      .select()
      .from(categories)
      .orderBy(asc(categories.sortOrder), asc(categories.createdAt));
  },

  async insert(values: NewCategoryRow): Promise<CategoryRow> {
    const [row] = await db.insert(categories).values(values).returning();
    if (!row) throw new Error("创建分类失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewCategoryRow>): Promise<CategoryRow | null> {
    const [row] = await db
      .update(categories)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(categories.id, id))
      .returning();
    return row ?? null;
  },

  /** 分类下是否还有商品（删除前校验，避免商品悬空） */
  async countGoods(id: string): Promise<number> {
    const rows = await db.select({ id: goods.id }).from(goods).where(eq(goods.categoryId, id));
    return rows.length;
  },

  /** 是否有子分类 */
  async countChildren(id: string): Promise<number> {
    const rows = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.parentId, id));
    return rows.length;
  },

  async deleteById(id: string): Promise<void> {
    await db.delete(categories).where(eq(categories.id, id));
  },
};

// ---------- 品牌商品库（品牌层） ----------

/**
 * 菜品「分类名」回填：`goods.category` 是迁移遗留的过渡列，新建/演示数据都只写 `category_id`，
 * 读出来永远是 null。但收银台、App 外带快单、门店菜单页都按 `goods.category` 分组/展示，
 * 所以在查询层统一 left join `categories` 把分类名回填进去，调用方与契约不变。
 */
function withCategoryName(row: GoodsRow, name: string | null | undefined): GoodsRow {
  return name ? { ...row, category: name } : row;
}

/** 带分类名的菜品查询列（配合 leftJoin categories 使用） */
const goodsWithCategory = {
  goods: goods,
  categoryName: categories.name,
};

export const goodsRepo = {
  async findById(id: string): Promise<GoodsRow | null> {
    const [row] = await db
      .select(goodsWithCategory)
      .from(goods)
      .leftJoin(categories, eq(categories.id, goods.categoryId))
      .where(eq(goods.id, id))
      .limit(1);
    return row ? withCategoryName(row.goods, row.categoryName) : null;
  },

  async findByCode(code: string): Promise<GoodsRow | null> {
    const [row] = await db.select().from(goods).where(eq(goods.code, code)).limit(1);
    return row ?? null;
  },

  async list(query: ListGoodsQuery): Promise<{ rows: GoodsRow[]; total: number }> {
    const conditions = [];
    if (query.pricingType) conditions.push(eq(goods.pricingType, query.pricingType));
    if (query.categoryId) conditions.push(eq(goods.categoryId, query.categoryId));
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(goods.name, kw), ilike(goods.code, kw))!);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const rows = await db
      .select(goodsWithCategory)
      .from(goods)
      .leftJoin(categories, eq(categories.id, goods.categoryId))
      .where(where)
      .orderBy(asc(goods.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(goods).where(where);
    return {
      rows: rows.map((row) => withCategoryName(row.goods, row.categoryName)),
      total: totalRow?.total ?? 0,
    };
  },

  /** 可供门店上架的候选菜品：品牌层启用，带关键词/分类过滤，不分页（可见范围在 service 层计算） */
  async listEnabledCandidates(query: AvailableGoodsQuery): Promise<GoodsRow[]> {
    const conditions = [eq(goods.status, "ENABLED")];
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(goods.name, kw), ilike(goods.code, kw))!);
    }
    if (query.categoryId) conditions.push(eq(goods.categoryId, query.categoryId));
    return db
      .select(goodsWithCategory)
      .from(goods)
      .leftJoin(categories, eq(categories.id, goods.categoryId))
      .where(and(...conditions))
      .orderBy(asc(goods.name))
      .then((rows) => rows.map((row) => withCategoryName(row.goods, row.categoryName)));
  },

  async insert(values: NewGoodsRow): Promise<GoodsRow> {
    const [row] = await db.insert(goods).values(values).returning();
    if (!row) throw new Error("创建菜品失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewGoodsRow>): Promise<GoodsRow | null> {
    const [row] = await db
      .update(goods)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(goods.id, id))
      .returning();
    if (!row) return null;
    // returning() 不能带 join：改了分类要补一次分类名，否则响应里的 category 又变回 null
    const category = row.categoryId ? await categoryRepo.findById(row.categoryId) : null;
    return withCategoryName(row, category?.name);
  },
};

// ---------- 菜品分发范围 ----------

export const goodsScopeRepo = {
  async listByGoods(goodsId: string): Promise<GoodsScopeRow[]> {
    return db
      .select()
      .from(goodsScopes)
      .where(eq(goodsScopes.goodsId, goodsId))
      .orderBy(asc(goodsScopes.createdAt));
  },

  /** 一次性取某门店祖先节点上命中的所有分发例外（用于批量可见性计算） */
  async listByOrgUnits(orgUnitIds: string[]): Promise<GoodsScopeRow[]> {
    if (orgUnitIds.length === 0) return [];
    return db.select().from(goodsScopes).where(inArray(goodsScopes.orgUnitId, orgUnitIds));
  },

  /** 全量替换某菜品的分发例外（删除+插入同事务，避免半配置状态） */
  async replaceForGoods(goodsId: string, values: NewGoodsScopeRow[]): Promise<GoodsScopeRow[]> {
    return db.transaction(async (tx) => {
      await tx.delete(goodsScopes).where(eq(goodsScopes.goodsId, goodsId));
      if (values.length === 0) return [];
      return tx.insert(goodsScopes).values(values).returning();
    });
  },

  /**
   * 原子应用分发配置：改策略 + 替换授权 + 下架失去资格的门店菜。
   * 「失去资格」在事务内、新授权写入后重算，而非由 service 在事务外预算——
   * 配合上架入口对 goods 行的 SELECT FOR UPDATE，二者互斥，杜绝并发窗口下
   * 「授权已撤销、门店却刚上架成功」的越权 write skew。
   * UPDATE goods 本身持有 goods 行锁直到提交，天然与上架入口互斥。
   */
  async applyDistribution(
    goodsId: string,
    distributionScope: "ALL" | "PARTIAL",
    values: NewGoodsScopeRow[],
  ): Promise<void> {
    await db.transaction(async (tx) => {
      await tx
        .update(goods)
        .set({ distributionScope, updatedAt: new Date() })
        .where(eq(goods.id, goodsId));
      await tx.delete(goodsScopes).where(eq(goodsScopes.goodsId, goodsId));
      if (values.length > 0) await tx.insert(goodsScopes).values(values);

      // ALL 全网可见，无人失去资格；PARTIAL 在事务内重算
      if (distributionScope === "ALL") return;
      const authorized = new Set(values.map((v) => v.orgUnitId));
      const activeRows = await tx
        .select({ storeId: storeGoods.storeId, orgUnitId: stores.orgUnitId })
        .from(storeGoods)
        .innerJoin(stores, eq(stores.id, storeGoods.storeId))
        .where(
          and(eq(storeGoods.goodsId, goodsId), inArray(storeGoods.status, ["ON_SALE", "SOLD_OUT"])),
        );
      const losingStoreIds: string[] = [];
      for (const row of activeRows) {
        const ancestors = await tx
          .select({ ancestorId: orgClosure.ancestorId })
          .from(orgClosure)
          .where(eq(orgClosure.descendantId, row.orgUnitId));
        if (!ancestors.some((a) => authorized.has(a.ancestorId))) losingStoreIds.push(row.storeId);
      }
      if (losingStoreIds.length > 0) {
        await tx
          .update(storeGoods)
          .set({ status: "OFF_SALE", updatedAt: new Date() })
          .where(
            and(
              eq(storeGoods.goodsId, goodsId),
              inArray(storeGoods.status, ["ON_SALE", "SOLD_OUT"]),
              inArray(storeGoods.storeId, losingStoreIds),
            ),
          );
      }
    });
  },
};

// ---------- 门店菜品 ----------

export const storeGoodsRepo = {
  async findByStoreAndGoods(storeId: string, goodsId: string): Promise<StoreGoodsRow | null> {
    const [row] = await db
      .select()
      .from(storeGoods)
      .where(and(eq(storeGoods.storeId, storeId), eq(storeGoods.goodsId, goodsId)))
      .limit(1);
    return row ?? null;
  },

  async findById(id: string): Promise<StoreGoodsRow | null> {
    const [row] = await db.select().from(storeGoods).where(eq(storeGoods.id, id)).limit(1);
    return row ?? null;
  },

  /** 该店已上架的菜品 ID 集合（用于 available 过滤） */
  async listGoodsIdsByStore(storeId: string): Promise<Set<string>> {
    const rows = await db
      .select({ goodsId: storeGoods.goodsId })
      .from(storeGoods)
      .where(eq(storeGoods.storeId, storeId));
    return new Set(rows.map((r) => r.goodsId));
  },

  /**
   * 品牌层停用菜品：把该菜在所有门店的「在售 / 售罄」统一改为下架。
   * 售罄在顾客端通常仍展示（只是暂不可下单），授权撤销后留着等于越权展示，故一并下架。
   * OFF_SALE 已是下架态，不动；只下不恢复，重新上架属门店意愿。
   */
  async offSaleByGoods(goodsId: string): Promise<void> {
    await db
      .update(storeGoods)
      .set({ status: "OFF_SALE", updatedAt: new Date() })
      .where(
        and(eq(storeGoods.goodsId, goodsId), inArray(storeGoods.status, ["ON_SALE", "SOLD_OUT"])),
      );
  },

  async listByStore(
    storeId: string,
    query: ListStoreGoodsQuery,
  ): Promise<{ rows: Array<{ storeGoods: StoreGoodsRow; goods: GoodsRow }>; total: number }> {
    const conditions = [eq(storeGoods.storeId, storeId)];
    if (query.status) conditions.push(eq(storeGoods.status, query.status));
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(goods.name, kw), ilike(goods.code, kw))!);
    }
    if (query.categoryId) conditions.push(eq(goods.categoryId, query.categoryId));
    const where = and(...conditions)!; // conditions 至少含 storeId 条件，必非空

    const rows = await db
      .select({ storeGoods: storeGoods, goods: goods, categoryName: categories.name })
      .from(storeGoods)
      .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
      .leftJoin(categories, eq(categories.id, goods.categoryId))
      .where(where)
      .orderBy(asc(goods.name))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db
      .select({ total: count() })
      .from(storeGoods)
      .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
      .where(where);
    return {
      rows: rows.map((row) => ({
        storeGoods: row.storeGoods,
        goods: withCategoryName(row.goods, row.categoryName),
      })),
      total: totalRow?.total ?? 0,
    };
  },

  async insert(values: NewStoreGoodsRow): Promise<StoreGoodsRow> {
    const [row] = await db.insert(storeGoods).values(values).returning();
    if (!row) throw new Error("门店上架菜品失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewStoreGoodsRow>): Promise<StoreGoodsRow | null> {
    const [row] = await db
      .update(storeGoods)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(storeGoods.id, id))
      .returning();
    return row ?? null;
  },
};

// ---------- 桌台档案 ----------

export const diningTableRepo = {
  async findById(id: string): Promise<DiningTableRow | null> {
    const [row] = await db.select().from(diningTables).where(eq(diningTables.id, id)).limit(1);
    return row ?? null;
  },

  /** 按门店列出桌台档案：排序号升序、同名兜底，桌面端按 zone 分组展示 */
  async listByStore(storeId: string): Promise<DiningTableRow[]> {
    return db
      .select()
      .from(diningTables)
      .where(eq(diningTables.storeId, storeId))
      .orderBy(asc(diningTables.sortOrder), asc(diningTables.name));
  },

  async insert(values: NewDiningTableRow): Promise<DiningTableRow> {
    const [row] = await db.insert(diningTables).values(values).returning();
    if (!row) throw new Error("创建桌台失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewDiningTableRow>): Promise<DiningTableRow | null> {
    const [row] = await db
      .update(diningTables)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(diningTables.id, id))
      .returning();
    return row ?? null;
  },
};
