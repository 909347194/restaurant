/** chat 数据访问：消息落库（幂等）/ 按门店游标查询 / 在职成员数 / 已读状态与未读计数 / 过期清理。 */
import { and, count, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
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
    kind?: "TEXT" | "IMAGE";
    content: string;
    imageUrl?: string | null;
    imageWidth?: number | null;
    imageHeight?: number | null;
    originalUrl?: string | null;
    originalStatus?: "NONE" | "PENDING" | "READY";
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

  /** 按门店 + 发送人 + clientMsgId 回查已有消息（图片接口幂等重试时避免重复写文件） */
  async findByClientMsgId(
    storeId: string,
    senderId: string,
    clientMsgId: string,
  ): Promise<StoreChatMessageRow | null> {
    const [row] = await db
      .select()
      .from(storeChatMessages)
      .where(
        and(
          eq(storeChatMessages.storeId, storeId),
          eq(storeChatMessages.senderId, senderId),
          eq(storeChatMessages.clientMsgId, clientMsgId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 按消息 ID 查询（原图补传鉴权 / 过期判断用） */
  async findById(id: string): Promise<StoreChatMessageRow | null> {
    const [row] = await db
      .select()
      .from(storeChatMessages)
      .where(eq(storeChatMessages.id, id))
      .limit(1);
    return row ?? null;
  },

  /**
   * 写入原图 URL（只写一次：WHERE original_url IS NULL）。
   * 返回更新后的行；并发/重复上传时返回已有行（调用方对比 originalUrl 决定是否删除重复文件）。
   */
  async setOriginalUrl(id: string, originalUrl: string): Promise<StoreChatMessageRow | null> {
    const [updated] = await db
      .update(storeChatMessages)
      .set({ originalUrl, originalStatus: "READY" })
      .where(and(eq(storeChatMessages.id, id), isNull(storeChatMessages.originalUrl)))
      .returning();
    if (updated) return updated;
    const [existing] = await db
      .select()
      .from(storeChatMessages)
      .where(eq(storeChatMessages.id, id))
      .limit(1);
    return existing ?? null;
  },

  /**
   * 按时间倒序取最近 limit 条（before 为游标，只取更早的；since 为保留期下界）；
   * 调用方负责反转成正序。
   */
  async listLatest(
    storeId: string,
    limit: number,
    before?: Date,
    since?: Date,
  ): Promise<StoreChatMessageRow[]> {
    const conditions = [eq(storeChatMessages.storeId, storeId)];
    if (before) conditions.push(lt(storeChatMessages.createdAt, before));
    if (since) conditions.push(gte(storeChatMessages.createdAt, since));
    return db
      .select()
      .from(storeChatMessages)
      .where(and(...conditions))
      .orderBy(desc(storeChatMessages.createdAt), desc(storeChatMessages.id))
      .limit(limit);
  },

  /**
   * 多店批量：各店最新一条消息（PG DISTINCT ON (store_id)，每店按 created_at、id 倒序取第一条）。
   * 总部群聊列表一次查询取全部门店最新消息，避免按门店循环 N+1。
   */
  async listLatestByStore(
    storeIds: readonly string[],
    since?: Date,
  ): Promise<Map<string, StoreChatMessageRow>> {
    const result = new Map<string, StoreChatMessageRow>();
    if (storeIds.length === 0) return result;
    const conditions = [inArray(storeChatMessages.storeId, [...storeIds])];
    if (since) conditions.push(gte(storeChatMessages.createdAt, since));
    const rows = await db
      .selectDistinctOn([storeChatMessages.storeId])
      .from(storeChatMessages)
      .where(and(...conditions))
      .orderBy(
        storeChatMessages.storeId,
        desc(storeChatMessages.createdAt),
        desc(storeChatMessages.id),
      );
    for (const row of rows) result.set(row.storeId, row);
    return result;
  },

  /**
   * 多店批量未读：只统计「有已读基线」的店，口径与 countUnreadSince 相同
   * （上次已读之后、别人发的消息；自己的消息不算未读）。无基线的店不出现在结果里（=0）。
   */
  async countUnreadByStore(
    employeeId: string,
    storeIds: readonly string[],
    since?: Date,
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (storeIds.length === 0) return result;
    const conditions = [
      inArray(storeChatMessages.storeId, [...storeIds]),
      gt(storeChatMessages.createdAt, storeChatReadStates.lastReadAt),
      ne(storeChatMessages.senderId, employeeId),
    ];
    if (since) conditions.push(gte(storeChatMessages.createdAt, since));
    const rows = await db
      .select({ storeId: storeChatMessages.storeId, total: count() })
      .from(storeChatMessages)
      .innerJoin(
        storeChatReadStates,
        and(
          eq(storeChatReadStates.storeId, storeChatMessages.storeId),
          eq(storeChatReadStates.employeeId, employeeId),
        ),
      )
      .where(and(...conditions))
      .groupBy(storeChatMessages.storeId);
    for (const row of rows) result.set(row.storeId, Number(row.total));
    return result;
  },

  /**
   * 多店批量在职成员数：与 countActiveMembers 同一口径（挂门店 storeId 或挂门店组织节点 orgUnitId 均算本店员工），
   * 一次取出相关在职员工的归属，在内存里按门店归并，避免按门店循环查询。
   */
  async countActiveMembersByStore(
    stores: readonly { id: string; orgUnitId: string }[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (stores.length === 0) return result;
    const storeIds = stores.map((store) => store.id);
    const orgUnitIds = [...new Set(stores.map((store) => store.orgUnitId))];
    const rows = await db
      .select({ storeId: employees.storeId, orgUnitId: employees.orgUnitId })
      .from(employees)
      .where(
        and(
          eq(employees.status, "ACTIVE"),
          or(inArray(employees.storeId, storeIds), inArray(employees.orgUnitId, orgUnitIds)),
        ),
      );
    for (const store of stores) {
      const memberCount = rows.filter(
        (row) => row.storeId === store.id || row.orgUnitId === store.orgUnitId,
      ).length;
      result.set(store.id, memberCount);
    }
    return result;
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
  async countUnreadSince(
    storeId: string,
    employeeId: string,
    since: Date,
    notBefore?: Date,
  ): Promise<number> {
    const conditions = [
      eq(storeChatMessages.storeId, storeId),
      gt(storeChatMessages.createdAt, since),
      ne(storeChatMessages.senderId, employeeId),
    ];
    if (notBefore) conditions.push(gte(storeChatMessages.createdAt, notBefore));
    const [row] = await db
      .select({ total: count() })
      .from(storeChatMessages)
      .where(and(...conditions));
    return Number(row?.total ?? 0);
  },

  /** 删除保留期之前的消息行，返回删除条数与全部图片 URL（压缩图 + 原图，供定时任务同步清理文件） */
  async deleteOlderThan(cutoff: Date): Promise<{ removed: number; imageUrls: string[] }> {
    const rows = await db
      .delete(storeChatMessages)
      .where(lt(storeChatMessages.createdAt, cutoff))
      .returning({ imageUrl: storeChatMessages.imageUrl, originalUrl: storeChatMessages.originalUrl });
    return {
      removed: rows.length,
      imageUrls: rows
        .flatMap((row) => [row.imageUrl, row.originalUrl])
        .filter((url): url is string => typeof url === "string" && url.length > 0),
    };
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
