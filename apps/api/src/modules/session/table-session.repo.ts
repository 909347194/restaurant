/**
 * session 数据访问：桌台会话 + 关联桌台档案展示字段。
 * 事务编排在 service（锁会话/锁桌台行）；repo 提供可组合查询/写入单元。
 * 桌台档案只读引用（跨模块经 store.index 门面的 diningTableRepo），不在此维护档案。
 */
import { and, desc, eq, inArray, lt, ne } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { diningTables, type DiningTableRow } from "../store/store.table.js";
import {
  tableSessions,
  type NewTableSessionRow,
  type TableSessionRow,
} from "./table-session.table.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface SessionWithTable {
  session: TableSessionRow;
  tableName: string;
  zone: string | null;
}

/** 占用桌台的会话状态：OPEN=用餐中，SETTLED=待清台 */
export const ACTIVE_SESSION_STATUSES = ["OPEN", "SETTLED"] as const;

export const sessionRepo = {
  async findById(id: string): Promise<TableSessionRow | null> {
    const [row] = await db.select().from(tableSessions).where(eq(tableSessions.id, id)).limit(1);
    return row ?? null;
  },

  async findWithTable(id: string): Promise<SessionWithTable | null> {
    const [row] = await db
      .select({ session: tableSessions, tableName: diningTables.name, zone: diningTables.zone })
      .from(tableSessions)
      .innerJoin(diningTables, eq(diningTables.id, tableSessions.tableId))
      .where(eq(tableSessions.id, id))
      .limit(1);
    return row ?? null;
  },

  async listWithTable(storeId: string, status?: string): Promise<SessionWithTable[]> {
    const conditions = [eq(tableSessions.storeId, storeId)];
    if (status) conditions.push(eq(tableSessions.status, status));
    return db
      .select({ session: tableSessions, tableName: diningTables.name, zone: diningTables.zone })
      .from(tableSessions)
      .innerJoin(diningTables, eq(diningTables.id, tableSessions.tableId))
      .where(and(...conditions))
      .orderBy(desc(tableSessions.openedAt));
  },

  /** 按会话 ID 批量取会话 + 桌台展示字段（顾客聊天 overview 聚合 Redis 会话用，避免 N+1） */
  async listWithTableByIds(ids: readonly string[]): Promise<SessionWithTable[]> {
    if (ids.length === 0) return [];
    return db
      .select({ session: tableSessions, tableName: diningTables.name, zone: diningTables.zone })
      .from(tableSessions)
      .innerJoin(diningTables, eq(diningTables.id, tableSessions.tableId))
      .where(inArray(tableSessions.id, [...ids]));
  },

  /** 事务内锁桌台档案行：同桌并发开台串行化 */
  async lockTableInTx(tx: Tx, tableId: string): Promise<DiningTableRow | null> {
    const [row] = await tx
      .select()
      .from(diningTables)
      .where(eq(diningTables.id, tableId))
      .for("update");
    return row ?? null;
  },

  /** 桌台档案读（无锁）：桌码签发等只读场景用 */
  async findTableById(tableId: string): Promise<DiningTableRow | null> {
    const [row] = await db.select().from(diningTables).where(eq(diningTables.id, tableId)).limit(1);
    return row ?? null;
  },

  /** 桌台当前占用态会话（OPEN / SETTLED）；excludeSessionId 用于换桌时排除自身 */
  async findActiveByTableInTx(
    tx: Tx,
    tableId: string,
    excludeSessionId?: string,
  ): Promise<TableSessionRow | null> {
    const conditions = [
      eq(tableSessions.tableId, tableId),
      inArray(tableSessions.status, [...ACTIVE_SESSION_STATUSES]),
    ];
    if (excludeSessionId) conditions.push(ne(tableSessions.id, excludeSessionId));
    const [row] = await tx
      .select()
      .from(tableSessions)
      .where(and(...conditions))
      .limit(1);
    return row ?? null;
  },

  /** 当前占用态会话（无锁读）：验签开台先查一次，命中即免事务快速返回 */
  async findActiveByTable(tableId: string): Promise<TableSessionRow | null> {
    const [row] = await db
      .select()
      .from(tableSessions)
      .where(and(eq(tableSessions.tableId, tableId), inArray(tableSessions.status, [...ACTIVE_SESSION_STATUSES])))
      .limit(1);
    return row ?? null;
  },

  async insertInTx(tx: Tx, values: NewTableSessionRow): Promise<TableSessionRow> {
    const [row] = await tx.insert(tableSessions).values(values).returning();
    if (!row) throw new Error("开台失败");
    return row;
  },

  async lockByIdInTx(tx: Tx, id: string): Promise<TableSessionRow | null> {
    const [row] = await tx
      .select()
      .from(tableSessions)
      .where(eq(tableSessions.id, id))
      .for("update");
    return row ?? null;
  },

  async lockManyInTx(tx: Tx, ids: string[]): Promise<TableSessionRow[]> {
    if (ids.length === 0) return [];
    // 固定排序加锁：避免两会话互并时相反顺序造成死锁
    return tx
      .select()
      .from(tableSessions)
      .where(inArray(tableSessions.id, [...new Set(ids)].sort()))
      .orderBy(tableSessions.id)
      .for("update");
  },

  async updateInTx(tx: Tx, id: string, patch: Partial<NewTableSessionRow>): Promise<TableSessionRow | null> {
    const [row] = await tx
      .update(tableSessions)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(tableSessions.id, id))
      .returning();
    return row ?? null;
  },

  async tableNameInTx(tx: Tx, tableId: string): Promise<string | null> {
    const [row] = await tx
      .select({ name: diningTables.name })
      .from(diningTables)
      .where(eq(diningTables.id, tableId))
      .limit(1);
    return row?.name ?? null;
  },

  /** 幽灵会话候选：OPEN 且开台早于截止时间（是否真有有效订单由 order 模块判断） */
  async listIdleOpenIds(openedBefore: Date): Promise<string[]> {
    const rows = await db
      .select({ id: tableSessions.id })
      .from(tableSessions)
      .where(and(eq(tableSessions.status, "OPEN"), lt(tableSessions.openedAt, openedBefore)));
    return rows.map((r) => r.id);
  },

  async abandonByIdsInTx(
    tx: Tx,
    ids: string[],
    now: Date,
  ): Promise<Array<{ id: string; storeId: string }>> {
    if (ids.length === 0) return [];
    return tx
      .update(tableSessions)
      .set({ status: "ABANDONED", closedAt: now, updatedAt: now })
      .where(and(inArray(tableSessions.id, ids), eq(tableSessions.status, "OPEN")))
      .returning({ id: tableSessions.id, storeId: tableSessions.storeId });
  },
};
