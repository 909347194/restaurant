/**
 * 顾客端体验增强服务：
 * - 同桌修改用餐人数（仅 OPEN 会话，广播给同桌实时刷新）；
 * - 最小埋点事件写入（只投影漏斗指标，不存敏感个人信息）。
 */
import {
  ERROR_CODES,
  SOCKET_EVENTS,
  type ConsumerAnalyticsBatchInput,
  type ConsumerAnalyticsBatchResult,
  type ConsumerSession,
  type ConsumerSessionPartySizeUpdateInput,
} from "@restaurant/shared";
import { and, eq } from "drizzle-orm";
import type { GuestTokenClaims } from "../../core/auth/guest-jwt.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { emitToConsumerSession } from "../../infra/socket/socket.gateway.js";
import { tableSessions } from "../session/table-session.table.js";
import { requireGuestContext } from "./consumer.auth.js";
import { buildConsumerSession } from "./consumer.service.js";
import { consumerAnalyticsEvents } from "./consumer.table.js";

/** 同桌修改用餐人数：锁定桌会话行，仅 OPEN 允许，成功广播 session 事件 */
export async function updateConsumerPartySize(
  input: ConsumerSessionPartySizeUpdateInput,
): Promise<ConsumerSession> {
  const guest = requireGuestContext();
  let changed = false;
  await db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(tableSessions)
      .where(and(eq(tableSessions.id, guest.sessionId), eq(tableSessions.storeId, guest.storeId)))
      .for("update");
    if (!session) {
      throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
    }
    if (session.status !== "OPEN") {
      throw new BusinessError(
        ERROR_CODES.SESSION_NOT_OPEN,
        session.status === "SETTLED"
          ? "本桌已结账，暂不能修改人数；如需帮助请联系服务员"
          : "本次用餐已结束，请重新扫码",
        409,
      );
    }
    if (session.partySize === input.partySize) return;
    await tx
      .update(tableSessions)
      .set({ partySize: input.partySize, updatedAt: new Date() })
      .where(eq(tableSessions.id, session.id));
    changed = true;
  });

  // 人数未变化时不广播，避免同桌收到无意义的「同桌刚更新了本桌信息」提示
  if (changed) {
    emitToConsumerSession(guest.sessionId, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, {
      storeId: guest.storeId,
      sessionId: guest.sessionId,
      status: "OPEN",
      actorGuestId: guest.guestId,
    });
  }
  return buildConsumerSession(guest.sessionId);
}

/** 写入客户端上报的最小埋点事件：令牌上下文优先，缺失时仅保留客户端平台与事件属性 */
export async function trackConsumerEvents(
  input: ConsumerAnalyticsBatchInput,
  auth?: { guestClaims?: GuestTokenClaims | null; memberId?: string | null },
): Promise<ConsumerAnalyticsBatchResult> {
  const claims = auth?.guestClaims ?? null;
  const now = new Date();
  const nowMs = now.getTime();
  // 客户端时间只作为参考：与服务端偏差超过 24 小时的（时钟错误/恶意伪造）统一落服务端时间
  const MAX_CLIENT_SKEW_MS = 24 * 60 * 60 * 1000;
  const rows = input.events.map((event) => {
    const reportedMs = event.at ? new Date(event.at).getTime() : NaN;
    const createdAt =
      Number.isFinite(reportedMs) && Math.abs(nowMs - reportedMs) <= MAX_CLIENT_SKEW_MS
        ? new Date(reportedMs)
        : now;
    return {
      eventName: event.name,
      storeId: claims?.storeId ?? null,
      tableSessionId: claims?.sessionId ?? null,
      guestId: claims?.sub ?? null,
      memberId: claims?.mid ?? auth?.memberId ?? null,
      channel: claims?.channel ?? event.platform ?? null,
      platform: event.platform ?? claims?.channel ?? null,
      props: event.props ?? {},
      createdAt,
    };
  });
  if (rows.length > 0) {
    await db.insert(consumerAnalyticsEvents).values(rows);
  }
  return { accepted: rows.length };
}
