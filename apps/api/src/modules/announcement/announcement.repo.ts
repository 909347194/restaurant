/**
 * announcement 数据访问：员工端只读（按时间窗 + 门店范围过滤）+ 管理端发布/撤回/管理列表 + 已读回执。
 */
import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import {
  announcementReads,
  announcements,
  type AnnouncementRow,
  type NewAnnouncementRow,
} from "./announcement.table.js";

export const announcementRepo = {
  /**
   * 对某门店员工可见的公告（含已读状态）：
   * - storeId 为 null 的员工只看「全部门店」公告；有门店的看「全部门店 + 本店」；
   * - activeOnly=true 时只取 startAt ≤ now < endAt 且未撤回（群聊顶部悬浮条）；
   * - activeOnly=false 时取全部未撤回的（含未开始/已过期，App 公告归档列表）。
   */
  async listVisible(params: {
    storeId: string | null;
    employeeId: string;
    now: Date;
    activeOnly: boolean;
    limit: number;
  }): Promise<(AnnouncementRow & { read: boolean })[]> {
    const scope =
      params.storeId === null
        ? isNull(announcements.storeId)
        : or(isNull(announcements.storeId), eq(announcements.storeId, params.storeId));
    const where = params.activeOnly
      ? and(
          scope,
          isNull(announcements.revokedAt),
          lte(announcements.startAt, params.now),
          gt(announcements.endAt, params.now),
        )
      : and(scope, isNull(announcements.revokedAt));

    const rows = await db
      .select({
        announcement: announcements,
        readAt: announcementReads.readAt,
      })
      .from(announcements)
      .leftJoin(
        announcementReads,
        and(
          eq(announcementReads.announcementId, announcements.id),
          eq(announcementReads.employeeId, params.employeeId),
        ),
      )
      .where(where)
      .orderBy(desc(announcements.startAt), desc(announcements.createdAt))
      .limit(params.limit);

    return rows.map((row) => ({ ...row.announcement, read: row.readAt !== null }));
  },

  /** 管理端：全部公告（含已撤回），按创建时间倒序 */
  async listAll(limit: number): Promise<AnnouncementRow[]> {
    return db.select().from(announcements).orderBy(desc(announcements.createdAt)).limit(limit);
  },

  async findById(id: string): Promise<AnnouncementRow | null> {
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id)).limit(1);
    return row ?? null;
  },

  async insert(values: NewAnnouncementRow): Promise<AnnouncementRow> {
    const [row] = await db.insert(announcements).values(values).returning();
    return row!;
  },

  async revoke(id: string, now: Date): Promise<AnnouncementRow | null> {
    const [row] = await db
      .update(announcements)
      .set({ revokedAt: now, updatedAt: now })
      .where(and(eq(announcements.id, id), isNull(announcements.revokedAt)))
      .returning();
    return row ?? null;
  },

  /** 标记已读：幂等（已读过保留首次时间） */
  async markRead(announcementId: string, employeeId: string, now: Date): Promise<Date> {
    await db
      .insert(announcementReads)
      .values({ announcementId, employeeId, readAt: now })
      .onConflictDoNothing();
    const [row] = await db
      .select({ readAt: announcementReads.readAt })
      .from(announcementReads)
      .where(
        and(
          eq(announcementReads.announcementId, announcementId),
          eq(announcementReads.employeeId, employeeId),
        ),
      )
      .limit(1);
    return row?.readAt ?? now;
  },
};
