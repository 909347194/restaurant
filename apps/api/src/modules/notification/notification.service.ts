/**
 * notification 业务规则：
 * - 站内通知只归本人（列表 / 未读数 / 标已读均按登录者收口，不能看/改他人通知）；
 * - `notifyEmployees()` 是给排班 / 考勤 / 公告等服务调用的唯一写入口：
 *   落库失败只记日志不抛出（通知不能拖垮主业务），落库成功后异步尽力发远程推送；
 * - 设备令牌注册 / 注销只操作自己名下的令牌。
 */
import {
  beijingBizDate,
  ERROR_CODES,
  type NotificationItem,
  type NotificationList,
  type NotificationType,
  type RegisterDeviceTokenInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { getAuthState } from "../employee/employee.service.js";
import { isQuietHours, resolvePushPolicy } from "./notification.policy.js";
import { isPushEnabled, sendExpoPush } from "./notification.push.js";
import { notificationRepo } from "./notification.repo.js";
import type { NotificationRow } from "./notification.table.js";

/** 列表上限：通知中心只展示最近 50 条（更早的归档在库里，不提供翻页，避免无限滚动） */
const LIST_LIMIT = 50;

async function currentEmployeeId(): Promise<string> {
  const ctx = getContext();
  if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  const state = await getAuthState(ctx.userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "仅在职员工可以查看通知", 403);
  }
  return ctx.userId;
}

function toDto(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    type: row.type as NotificationType,
    title: row.title,
    body: row.body,
    data: (row.data ?? {}) as Record<string, unknown>,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface NotifyInput {
  employeeIds: readonly (string | null | undefined)[];
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** 操作者本人不通知自己（店长给自己补卡 / 改自己排班 / 发公告） */
  excludeEmployeeId?: string | null;
}

/**
 * 给一批员工发通知：去重、排除操作者本人 → 落库 → 异步尽力发推送。
 * 永不抛出：通知是旁路能力，失败只记日志，绝不能让排班保存 / 补卡 / 发公告失败。
 */
export async function notifyEmployees(input: NotifyInput): Promise<number> {
  const ids = [
    ...new Set(
      input.employeeIds.filter(
        (id): id is string => Boolean(id) && id !== input.excludeEmployeeId,
      ),
    ),
  ];
  if (ids.length === 0) return 0;
  try {
    const title = input.title.slice(0, 80);
    const body = input.body.slice(0, 300);
    const data = input.data ?? {};
    const rows = await notificationRepo.insertMany(
      ids.map((employeeId) => ({ employeeId, type: input.type, title, body, data })),
    );
    void dispatchPush(input.type, ids, title, body, data).catch((error) => {
      pinoLogger.warn({ err: String(error) }, "通知推送分发失败（忽略）");
    });
    return rows.length;
  } catch (error) {
    pinoLogger.warn({ err: String(error), type: input.type }, "站内通知落库失败（忽略，不影响主业务）");
    return 0;
  }
}

/**
 * 给员工名下的设备令牌发 Expo 推送（失效令牌顺手清掉）。
 * 发送前按 `resolvePushPolicy` 过滤：安静时段全不发；排休日只发排班变动；公告静默送达。
 * 被过滤掉的人只是「不响系统通知」，站内通知已落库，打开 App 一样能在通知中心 / 角标看到。
 */
async function dispatchPush(
  type: NotificationType,
  employeeIds: readonly string[],
  title: string,
  body: string,
  data: Record<string, unknown>,
): Promise<void> {
  if (!isPushEnabled() || employeeIds.length === 0) return;
  const now = new Date();
  if (isQuietHours(now)) return;

  // 除排班变动外，先查收件人今天是否排休（REST_FULL）——排休日只落站内，不推送打扰
  const restingIds =
    type === "SCHEDULE_CHANGED"
      ? []
      : await notificationRepo.listRestFullEmployeeIds(employeeIds, beijingBizDate(now));
  const resting = new Set(restingIds);
  const decisions = employeeIds
    .map((id) => ({ id, policy: resolvePushPolicy({ type, now, isRestDay: resting.has(id) }) }))
    .filter((item) => item.policy.deliver);
  if (decisions.length === 0) return;
  const allowedIds = decisions.map((item) => item.id);
  const silent = decisions[0]!.policy.silent;

  const targets = await notificationRepo.listTokensByEmployees(allowedIds);
  if (targets.length === 0) return;
  const result = await sendExpoPush(
    targets.map((target) => ({
      to: target.token,
      title,
      body,
      // 带上 type：App 前台收到时据此决定是否播放提示音（公告静默）与是否叠加 App 内轻触感
      data: { ...data, type },
      silent,
    })),
  );
  if (result.invalidTokens.length > 0) await notificationRepo.deleteTokens(result.invalidTokens);
}

/** 我的通知列表（最近 50 条 + 未读数） */
export async function listMyNotifications(): Promise<NotificationList> {
  const employeeId = await currentEmployeeId();
  const [rows, unreadCount] = await Promise.all([
    notificationRepo.listByEmployee(employeeId, LIST_LIMIT),
    notificationRepo.countUnread(employeeId),
  ]);
  return { items: rows.map(toDto), unreadCount };
}

/** 仅未读数（首页铃铛角标轻量轮询用；比拉整张列表省） */
export async function getMyUnreadCount(): Promise<{ count: number }> {
  const employeeId = await currentEmployeeId();
  return { count: await notificationRepo.countUnread(employeeId) };
}

/** 标记单条已读：只能标自己的；不存在或不是自己的统一 404（不泄露存在性）；已读幂等 */
export async function markNotificationRead(id: string): Promise<NotificationItem> {
  const employeeId = await currentEmployeeId();
  const row = await notificationRepo.findOwned(id, employeeId);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "通知不存在", 404);
  if (!row.readAt) {
    await notificationRepo.markRead(id, employeeId);
    const fresh = await notificationRepo.findOwned(id, employeeId);
    return toDto(fresh ?? { ...row, readAt: new Date() });
  }
  return toDto(row);
}

/** 全部标已读 */
export async function markAllNotificationsRead(): Promise<{ updated: number }> {
  const employeeId = await currentEmployeeId();
  return { updated: await notificationRepo.markAllRead(employeeId) };
}

/** 注册设备推送令牌（登录后调用；同一 token 重复注册幂等） */
export async function registerDeviceToken(
  input: RegisterDeviceTokenInput,
): Promise<{ ok: true }> {
  const employeeId = await currentEmployeeId();
  await notificationRepo.upsertDeviceToken(employeeId, input.token, input.platform);
  return { ok: true };
}

/** 注销设备推送令牌（退出登录 / 换账号时调用） */
export async function unregisterDeviceToken(token: string): Promise<{ ok: true }> {
  const employeeId = await currentEmployeeId();
  await notificationRepo.deleteDeviceToken(employeeId, token);
  return { ok: true };
}
