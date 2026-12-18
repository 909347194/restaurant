/**
 * store 数据访问：组织单元树（邻接表 + 闭包表）、门店、菜品库、门店菜品。
 * 闭包表维护：新增节点把「所有祖先 + 自己」 Cross Join 写闭包；删除节点先删子树闭包。
 */
import { and, asc, count, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type {
  ListDishesQuery,
  ListStoreDishesQuery,
  OrgUnitStatus,
} from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import {
  dishes,
  orgClosure,
  orgUnits,
  storeDishes,
  stores,
  type DishRow,
  type NewDishRow,
  type NewOrgUnitRow,
  type NewStoreDishRow,
  type NewStoreRow,
  type OrgUnitRow,
  type StoreDishRow,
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
    return db.select().from(orgUnits).where(eq(orgUnits.type, type)).orderBy(asc(orgUnits.sortOrder));
  },

  async list(): Promise<OrgUnitRow[]> {
    return db.select().from(orgUnits).orderBy(asc(orgUnits.sortOrder), asc(orgUnits.createdAt));
  },

  async insert(values: NewOrgUnitRow): Promise<OrgUnitRow> {
    const [row] = await db.insert(orgUnits).values(values).returning();
    if (!row) throw new Error("创建组织单元失败");
    return row;
  },

  async updateById(
    id: string,
    patch: Partial<NewOrgUnitRow>,
  ): Promise<OrgUnitRow | null> {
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

// ---------- 菜品库（品牌层） ----------

export const dishRepo = {
  async findById(id: string): Promise<DishRow | null> {
    const [row] = await db.select().from(dishes).where(eq(dishes.id, id)).limit(1);
    return row ?? null;
  },

  async findByCode(code: string): Promise<DishRow | null> {
    const [row] = await db.select().from(dishes).where(eq(dishes.code, code)).limit(1);
    return row ?? null;
  },

  async list(query: ListDishesQuery): Promise<{ rows: DishRow[]; total: number }> {
    const conditions = [];
    if (query.status) conditions.push(eq(dishes.status, query.status));
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(dishes.name, kw), ilike(dishes.code, kw), ilike(dishes.category, kw))!);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const rows = await db
      .select()
      .from(dishes)
      .where(where)
      .orderBy(asc(dishes.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(dishes).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  async insert(values: NewDishRow): Promise<DishRow> {
    const [row] = await db.insert(dishes).values(values).returning();
    if (!row) throw new Error("创建菜品失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewDishRow>): Promise<DishRow | null> {
    const [row] = await db
      .update(dishes)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(dishes.id, id))
      .returning();
    return row ?? null;
  },
};

// ---------- 门店菜品 ----------

export const storeDishRepo = {
  async findByStoreAndDish(storeId: string, dishId: string): Promise<StoreDishRow | null> {
    const [row] = await db
      .select()
      .from(storeDishes)
      .where(and(eq(storeDishes.storeId, storeId), eq(storeDishes.dishId, dishId)))
      .limit(1);
    return row ?? null;
  },

  async findById(id: string): Promise<StoreDishRow | null> {
    const [row] = await db.select().from(storeDishes).where(eq(storeDishes.id, id)).limit(1);
    return row ?? null;
  },

  async listByStore(
    storeId: string,
    query: ListStoreDishesQuery,
  ): Promise<{ rows: Array<{ storeDish: StoreDishRow; dish: DishRow }>; total: number }> {
    const conditions = [eq(storeDishes.storeId, storeId)];
    if (query.status) conditions.push(eq(storeDishes.status, query.status));
    if (query.keyword) {
      const kw = `%${query.keyword}%`;
      conditions.push(or(ilike(dishes.name, kw), ilike(dishes.code, kw))!);
    }
    if (query.category) conditions.push(eq(dishes.category, query.category));
    const where = and(...conditions)!; // conditions 至少含 storeId 条件，必非空

    const rows = await db
      .select({ storeDish: storeDishes, dish: dishes })
      .from(storeDishes)
      .innerJoin(dishes, eq(dishes.id, storeDishes.dishId))
      .where(where)
      .orderBy(asc(dishes.category), asc(dishes.name))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db
      .select({ total: count() })
      .from(storeDishes)
      .innerJoin(dishes, eq(dishes.id, storeDishes.dishId))
      .where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  async insert(values: NewStoreDishRow): Promise<StoreDishRow> {
    const [row] = await db.insert(storeDishes).values(values).returning();
    if (!row) throw new Error("门店上架菜品失败");
    return row;
  },

  async updateById(id: string, patch: Partial<NewStoreDishRow>): Promise<StoreDishRow | null> {
    const [row] = await db
      .update(storeDishes)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(storeDishes.id, id))
      .returning();
    return row ?? null;
  },
};
