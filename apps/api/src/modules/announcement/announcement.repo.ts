/**
 * announcement 数据访问：
 * - 员工端只读（时间窗 + 范围过滤：ALL 全部门店 / STORES 指定门店）；
 * - 管理端列表（按数据范围：总部域全部 / 门店只能看自己范围内的 STORES 公告）；
 * - 目标门店（announcement_stores）批量读取；已读回执幂等写入。
 */
import { and, desc, eq, exists, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import {
  announcementReads,
  announcementStores,
  announcements,
  type AnnouncementRow,
  type NewAnnouncementRow,
} from "./announcement.table.js";

/** 可见范围条件：allStores → 不限；否则 = ALL 公告 + 命中 storeIds 的 STORES 公告 */
function scopeCondition(params: {
  allStores: boolean;
  storeIds: readonly string[];
}): SQL | undefined {
  if (params.allStores) return undefined;
  const allStoresAnnouncement = eq(announcements.scopeType, "ALL");
  if (params.storeIds.length === 0) return allStoresAnnouncement;
  const targeted = exists(
    db
      .select({ one: sql`1` })
      .from(announcementStores)
      .where(
        and(
          eq(announcementStores.announcementId, announcements.id),
          inArray(announcementStores.storeId, [...params.storeIds]),
        ),
      ),
  );
  return or(allStoresAnnouncement, targeted);
}

export const announcementRepo = {
  /**
   * 对当前登录者可见的公告（含已读状态）：
   * - allStores=true（总部跨店范围）：不看门店范围，全部未撤回公告可见；
   * - 否则：scopeType=ALL 的公告 + 目标门店命中 storeIds 的 STORES 公告；
   * - activeOnly=true 时只取 startAt ≤ now < endAt 且未撤回（群聊顶部悬浮条）；
   * - activeOnly=false 时取全部未撤回的（含未开始/已过期，App 公告归档列表）。
   */
  async listVisible(params: {
    allStores: boolean;
    storeIds: readonly string[];
    employeeId: string;
    now: Date;
    activeOnly: boolean;
    limit: number;
  }): Promise<(AnnouncementRow & { read: boolean })[]> {
    const conditions: SQL[] = [isNull(announcements.revokedAt)];
    const scope = scopeCondition(params);
    if (scope) conditions.push(scope);
    if (params.activeOnly) {
      conditions.push(lte(announcements.startAt, params.now), gt(announcements.endAt, params.now));
    }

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
      .where(and(...conditions))
      .orderBy(desc(announcements.startAt), desc(announcements.createdAt))
      .limit(params.limit);

    return rows.map((row) => ({ ...row.announcement, read: row.readAt !== null }));
  },

  /** 管理端：全部公告（含已撤回），按创建时间倒序（用于总部跨店范围） */
  async listAll(limit: number): Promise<AnnouncementRow[]> {
    return db.select().from(announcements).orderBy(desc(announcements.createdAt)).limit(limit);
  },

  /**
   * 管理端：按数据范围取可管理的公告（含已撤回）：
   * - 总部跨店范围 → 全部；
   * - 门店范围 → 只取目标门店在自己范围内的 STORES 公告（全公司公告归总部管）。
   */
  async listForManage(params: {
    allStores: boolean;
    storeIds: readonly string[];
    limit: number;
  }): Promise<AnnouncementRow[]> {
    if (params.allStores) return this.listAll(params.limit);
    if (params.storeIds.length === 0) return [];
    const targeted = exists(
      db
        .select({ one: sql`1` })
        .from(announcementStores)
        .where(
          and(
            eq(announcementStores.announcementId, announcements.id),
            inArray(announcementStores.storeId, [...params.storeIds]),
          ),
        ),
    );
    return db
      .select()
      .from(announcements)
      .where(and(eq(announcements.scopeType, "STORES"), targeted))
      .orderBy(desc(announcements.createdAt))
      .limit(params.limit);
  },

  async findById(id: string): Promise<AnnouncementRow | null> {
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id)).limit(1);
    return row ?? null;
  },

  async insert(values: NewAnnouncementRow): Promise<AnnouncementRow> {
    const [row] = await db.insert(announcements).values(values).returning();
    return row!;
  },

  /** 批量读取公告的目标门店（带门店名）：Map<announcementId, {id,name}[]>；全部门店公告没有关联行 */
  async listTargets(
    announcementIds: readonly string[],
  ): Promise<Map<string, { id: string; name: string }[]>> {
    const result = new Map<string, { id: string; name: string }[]>();
    if (announcementIds.length === 0) return result;
    const rows = await db
      .select({
        announcementId: announcementStores.announcementId,
        id: stores.id,
        name: stores.name,
      })
      .from(announcementStores)
      .innerJoin(stores, eq(stores.id, announcementStores.storeId))
      .where(inArray(announcementStores.announcementId, [...announcementIds]))
      .orderBy(stores.name);
    for (const row of rows) {
      const list = result.get(row.announcementId) ?? [];
      list.push({ id: row.id, name: row.name });
      result.set(row.announcementId, list);
    }
    return result;
  },

  /** 某条公告的目标门店里是否有命中 storeIds 的（单条可见性校验用） */
  async hasTargetInStores(announcementId: string, storeIds: readonly string[]): Promise<boolean> {
    if (storeIds.length === 0) return false;
    const [row] = await db
      .select({ one: sql`1` })
      .from(announcementStores)
      .where(
        and(
          eq(announcementStores.announcementId, announcementId),
          inArray(announcementStores.storeId, [...storeIds]),
        ),
      )
      .limit(1);
    return Boolean(row);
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
