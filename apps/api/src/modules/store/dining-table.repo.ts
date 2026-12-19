/** 桌台档案数据访问。 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { diningTables, type DiningTableRow, type NewDiningTableRow } from "./dining-table.table.js";

export const diningTableRepo = {
  async listByStore(storeId: string): Promise<DiningTableRow[]> {
    return db
      .select()
      .from(diningTables)
      .where(eq(diningTables.storeId, storeId))
      .orderBy(asc(diningTables.sortOrder), asc(diningTables.createdAt));
  },

  async findById(id: string): Promise<DiningTableRow | null> {
    const [row] = await db.select().from(diningTables).where(eq(diningTables.id, id)).limit(1);
    return row ?? null;
  },

  async findByName(storeId: string, name: string): Promise<DiningTableRow | null> {
    const [row] = await db
      .select()
      .from(diningTables)
      .where(and(eq(diningTables.storeId, storeId), eq(diningTables.name, name)))
      .limit(1);
    return row ?? null;
  },

  async insert(values: NewDiningTableRow): Promise<DiningTableRow> {
    const [row] = await db.insert(diningTables).values(values).returning();
    return row!;
  },

  async update(id: string, patch: Partial<NewDiningTableRow>): Promise<DiningTableRow | null> {
    const [row] = await db
      .update(diningTables)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(diningTables.id, id))
      .returning();
    return row ?? null;
  },

  async delete(id: string): Promise<DiningTableRow | null> {
    const [row] = await db.delete(diningTables).where(eq(diningTables.id, id)).returning();
    return row ?? null;
  },
};
