/**
 * 顾客端体验增强服务：
 * - 同桌修改用餐人数（仅 OPEN 会话，广播给同桌实时刷新）；
 * - 呼叫服务员（同桌 30 秒内去重，落库并广播给门店员工实时通道）；
 * - 最小埋点事件写入（只投影漏斗指标，不存敏感个人信息）。
 */
import {
  CONSUMER_SERVICE_REQUEST_DEDUPE_SECONDS,
  ERROR_CODES,
  SOCKET_EVENTS,
  type ConsumerAnalyticsBatchInput,
  type ConsumerAnalyticsBatchResult,
  type ConsumerCallStaffInput,
  type ConsumerCallStaffResult,
  type ConsumerSession,
  type ConsumerSessionPartySizeUpdateInput,
} from "@restaurant/shared";
import { and, desc, eq, gt } from "drizzle-orm";
import type { GuestTokenClaims } from "../../core/auth/guest-jwt.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import {
  emitConsumerServiceRequestedToStaff,
  emitToConsumerSession,
} from "../../infra/socket/socket.gateway.js";
import { sessionRepo } from "../session/table-session.repo.js";
import { tableSessions } from "../session/table-session.table.js";
import { requireGuestContext } from "./consumer.auth.js";
import { buildConsumerSession } from "./consumer.service.js";
import {
  consumerAnalyticsEvents,
  consumerServiceRequests,
} from "./consumer.table.js";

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

/** 呼叫服务员：OPEN / SETTLED 均可求助（已结账待清台也常需要叫人），同会话短时间去重 */
export async function callConsumerStaff(
  input: ConsumerCallStaffInput,
): Promise<ConsumerCallStaffResult> {
  const guest = requireGuestContext();
  const joined = await sessionRepo.findWithTable(guest.sessionId);
  if (!joined || joined.session.storeId !== guest.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
  }
  if (joined.session.status !== "OPEN" && joined.session.status !== "SETTLED") {
    throw new BusinessError(ERROR_CODES.SESSION_NOT_OPEN, "本次用餐已结束，请重新扫码", 409);
  }

  const note = input.note?.trim() || null;
  const result = await db.transaction(async (tx) => {
    // 锁桌会话行，串行化同会话并发呼叫，避免短时间内插入多条重复请求
    const [session] = await tx
      .select()
      .from(tableSessions)
      .where(eq(tableSessions.id, guest.sessionId))
      .for("update");
    if (!session || session.storeId !== guest.storeId) {
      throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "桌台会话不存在或已失效，请重新扫码", 401);
    }
    // 锁内再次校验状态：防止预检查后、拿锁前会话刚好被结账/关闭
    if (session.status !== "OPEN" && session.status !== "SETTLED") {
      throw new BusinessError(ERROR_CODES.SESSION_NOT_OPEN, "本次用餐已结束，请重新扫码", 409);
    }
    const since = new Date(Date.now() - CONSUMER_SERVICE_REQUEST_DEDUPE_SECONDS * 1000);
    const [existing] = await tx
      .select()
      .from(consumerServiceRequests)
      .where(
        and(
          eq(consumerServiceRequests.tableSessionId, guest.sessionId),
          eq(consumerServiceRequests.status, "PENDING"),
          gt(consumerServiceRequests.createdAt, since),
        ),
      )
      .orderBy(desc(consumerServiceRequests.createdAt))
      .limit(1);
    if (existing) {
      return { row: existing, deduped: true };
    }
    const [row] = await tx
      .insert(consumerServiceRequests)
      .values({
        storeId: guest.storeId,
        tableSessionId: guest.sessionId,
        guestId: guest.guestId,
        requestType: "CALL_STAFF",
        note,
      })
      .returning();
    if (!row) throw new Error("创建呼叫服务员请求失败");
    return { row, deduped: false };
  });

  if (!result.deduped) {
    try {
      emitConsumerServiceRequestedToStaff(guest.storeId, {
        storeId: guest.storeId,
        sessionId: guest.sessionId,
        requestId: result.row.id,
        tableId: joined.session.tableId ?? null,
        tableName: joined.tableName ?? null,
        requestType: "CALL_STAFF",
        note: result.row.note,
        createdAt: result.row.createdAt.toISOString(),
      });
    } catch {
      // 实时推送 best-effort：请求已落库，门店后续可经接口/日志发现
    }
  }

  return {
    requestId: result.row.id,
    deduped: result.deduped,
    createdAt: result.row.createdAt.toISOString(),
  };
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
