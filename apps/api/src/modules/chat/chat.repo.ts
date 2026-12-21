/** chat 数据访问：消息落库（幂等）/ 按门店游标查询 / 在职成员数 / 已读状态与未读计数。 */
import { and, count, desc, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { storeChatMessages, storeChatReadStates, type StoreChatMessageRow } from "./chat.table.js";

export const chatRepo = {
  /**
   * 幂等写入：同门店同发送人同 clientMsgId 只落一条。
   * 冲突时回查已有行并返回 inserted=false，由调用方决定是否广播实时事件。
   */
  async insertIdempotent(values: {
    storeId: string;
    senderId: string;
    senderName: string;
    senderRoles: string[];
    content: string;
    clientMsgId: string;
  }): Promise<{ row: StoreChatMessageRow; inserted: boolean }> {
    const [insertedRow] = await db
      .insert(storeChatMessages)
      .values(values)
      .onConflictDoNothing({
        target: [
          storeChatMessages.storeId,
          storeChatMessages.senderId,
          storeChatMessages.clientMsgId,
        ],
      })
      .returning();
    if (insertedRow) return { row: insertedRow, inserted: true };

    const [existing] = await db
      .select()
      .from(storeChatMessages)
      .where(
        and(
          eq(storeChatMessages.storeId, values.storeId),
          eq(storeChatMessages.senderId, values.senderId),
          eq(storeChatMessages.clientMsgId, values.clientMsgId),
        ),
      )
      .limit(1);
    if (!existing) throw new Error("store chat message conflict but row not found");
    return { row: existing, inserted: false };
  },

  /** 按时间倒序取最近 limit 条（before 为游标，只取更早的）；调用方负责反转成正序 */
  async listLatest(storeId: string, limit: number, before?: Date): Promise<StoreChatMessageRow[]> {
    const conditions = [eq(storeChatMessages.storeId, storeId)];
    if (before) conditions.push(lt(storeChatMessages.createdAt, before));
    return db
      .select()
      .from(storeChatMessages)
      .where(and(...conditions))
      .orderBy(desc(storeChatMessages.createdAt), desc(storeChatMessages.id))
      .limit(limit);
  },

  /** 本店在职成员数：挂具体门店（storeId）或挂门店组织节点（orgUnitId）均算本店员工 */
  async countActiveMembers(storeId: string, storeOrgUnitId: string): Promise<number> {
    const [row] = await db
      .select({ total: count() })
      .from(employees)
      .where(
        and(
          eq(employees.status, "ACTIVE"),
          or(eq(employees.storeId, storeId), eq(employees.orgUnitId, storeOrgUnitId)),
        ),
      );
    return Number(row?.total ?? 0);
  },

  /** 上次已读时间；null = 还没有已读基线（从没打开过门店群） */
  async getLastReadAt(storeId: string, employeeId: string): Promise<Date | null> {
    const [row] = await db
      .select({ lastReadAt: storeChatReadStates.lastReadAt })
      .from(storeChatReadStates)
      .where(
        and(
          eq(storeChatReadStates.storeId, storeId),
          eq(storeChatReadStates.employeeId, employeeId),
        ),
      )
      .limit(1);
    return row?.lastReadAt ?? null;
  },

  /**
   * 未读计数：since 之后别人发的消息（自己的消息不算未读）。
   * 直接对消息表现算，不维护计数字段：计数字段一旦与消息表不同步就要靠补偿修。
   */
  async countUnreadSince(storeId: string, employeeId: string, since: Date): Promise<number> {
    const [row] = await db
      .select({ total: count() })
      .from(storeChatMessages)
      .where(
        and(
          eq(storeChatMessages.storeId, storeId),
          gt(storeChatMessages.createdAt, since),
          ne(storeChatMessages.senderId, employeeId),
        ),
      );
    return Number(row?.total ?? 0);
  },

  /**
   * 标记已读：幂等 upsert，已读时间只会前进（GREATEST）——
   * 并发两个「标记已读」请求不会把时间写回更早，重新打开旧页面也不会倒退回未读。
   */
  async markRead(storeId: string, employeeId: string, at: Date): Promise<Date> {
    const [row] = await db
      .insert(storeChatReadStates)
      .values({ storeId, employeeId, lastReadAt: at, updatedAt: at })
      .onConflictDoUpdate({
        target: [storeChatReadStates.storeId, storeChatReadStates.employeeId],
        set: {
          lastReadAt: sql`GREATEST(${storeChatReadStates.lastReadAt}, ${at.toISOString()}::timestamptz)`,
          updatedAt: at,
        },
      })
      .returning({ lastReadAt: storeChatReadStates.lastReadAt });
    return row?.lastReadAt ?? at;
  },
};
