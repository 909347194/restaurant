/**
 * notification 数据访问：通知落库 / 列表 / 未读数 / 标已读、设备令牌增删查、
 * 以及公告推送的收件人解析（范围门店内在职员工）。
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import { employees } from "../employee/employee.table.js";
import { employeeSchedules } from "../schedule/schedule.table.js";
import { stores } from "../store/store.table.js";
import {
  deviceTokens,
  notifications,
  type NewNotificationRow,
  type NotificationRow,
} from "./notification.table.js";

export const notificationRepo = {
  async insertMany(rows: readonly NewNotificationRow[]): Promise<NotificationRow[]> {
    if (rows.length === 0) return [];
    return db.insert(notifications).values([...rows]).returning();
  },

  async listByEmployee(employeeId: string, limit: number): Promise<NotificationRow[]> {
    return db
      .select()
      .from(notifications)
      .where(eq(notifications.employeeId, employeeId))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit);
  },

  async countUnread(employeeId: string): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.employeeId, employeeId), isNull(notifications.readAt)));
    return row?.count ?? 0;
  },

  async findOwned(id: string, employeeId: string): Promise<NotificationRow | null> {
    const [row] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, id), eq(notifications.employeeId, employeeId)))
      .limit(1);
    return row ?? null;
  },

  /** 标记单条已读（只能标自己的；已读则不动 read_at，幂等） */
  async markRead(id: string, employeeId: string): Promise<void> {
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.id, id),
          eq(notifications.employeeId, employeeId),
          isNull(notifications.readAt),
        ),
      );
  },

  /** 全部标已读：返回本次新标已读的条数 */
  async markAllRead(employeeId: string): Promise<number> {
    const updated = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.employeeId, employeeId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return updated.length;
  },

  /** 注册 / 刷新设备令牌：同一令牌重复注册幂等；换人登录时归属改到新员工 */
  async upsertDeviceToken(employeeId: string, token: string, platform: string): Promise<void> {
    await db
      .insert(deviceTokens)
      .values({ employeeId, token, platform })
      .onConflictDoUpdate({
        target: deviceTokens.token,
        set: { employeeId, platform, updatedAt: new Date() },
      });
  },

  /** 注销设备令牌：只删自己名下的（防止用别人的 token 做注销） */
  async deleteDeviceToken(employeeId: string, token: string): Promise<void> {
    await db
      .delete(deviceTokens)
      .where(and(eq(deviceTokens.employeeId, employeeId), eq(deviceTokens.token, token)));
  },

  /** 指定员工中「这一天排休一天（REST_FULL）」的人（推送防打扰：排休日不推知会类通知） */
  async listRestFullEmployeeIds(
    employeeIds: readonly string[],
    workDate: string,
  ): Promise<string[]> {
    if (employeeIds.length === 0) return [];
    const rows = await db
      .select({ employeeId: employeeSchedules.employeeId })
      .from(employeeSchedules)
      .where(
        and(
          inArray(employeeSchedules.employeeId, [...employeeIds]),
          eq(employeeSchedules.workDate, workDate),
          eq(employeeSchedules.shiftCode, "REST_FULL"),
        ),
      );
    return rows.map((row) => row.employeeId);
  },

  async listTokensByEmployees(
    employeeIds: readonly string[],
  ): Promise<{ token: string; employeeId: string }[]> {
    if (employeeIds.length === 0) return [];
    return db
      .select({ token: deviceTokens.token, employeeId: deviceTokens.employeeId })
      .from(deviceTokens)
      .where(inArray(deviceTokens.employeeId, [...employeeIds]));
  },

  /** 清理 Expo 回执判定为失效的令牌（DeviceNotRegistered / InvalidCredentials） */
  async deleteTokens(tokens: readonly string[]): Promise<void> {
    if (tokens.length === 0) return;
    await db.delete(deviceTokens).where(inArray(deviceTokens.token, [...tokens]));
  },

  /**
   * 公告推送收件人：ALL → 全部在职员工；指定门店 → 挂在门店（storeId）或门店组织节点（orgUnitId）的在职员工。
   * 与排班名录 / 门店群同口径（双轨归属都算本店员工）。
   */
  async listActiveEmployeeIdsForStores(storeIds: readonly string[] | "ALL"): Promise<string[]> {
    if (storeIds === "ALL") {
      const rows = await db
        .select({ id: employees.id })
        .from(employees)
        .where(eq(employees.status, "ACTIVE"));
      return rows.map((row) => row.id);
    }
    if (storeIds.length === 0) return [];
    const orgUnits = await db
      .select({ orgUnitId: stores.orgUnitId })
      .from(stores)
      .where(inArray(stores.id, [...storeIds]));
    const orgUnitIds = orgUnits
      .map((row) => row.orgUnitId)
      .filter((id): id is string => Boolean(id));
    const rows = await db
      .select({ id: employees.id })
      .from(employees)
      .where(
        and(
          eq(employees.status, "ACTIVE"),
          orgUnitIds.length > 0
            ? or(
                inArray(employees.storeId, [...storeIds]),
                inArray(employees.orgUnitId, orgUnitIds),
              )
            : inArray(employees.storeId, [...storeIds]),
        ),
      );
    return rows.map((row) => row.id);
  },
};
