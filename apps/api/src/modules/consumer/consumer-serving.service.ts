/**
 * 顾客自助起菜：
 * - 把本桌未叫起的稍后上菜订单直接写入 calledAt（复用 setSessionKitchenHoldInTx，不再走服务聊天转人工确认）；
 * - 幂等：本桌没有等叫单时返回当前会话，不重复广播；
 * - 锁桌会话行，与下单/收款/结账/员工等叫操作串行；
 * - 提交后同步：本桌顾客 Room（含同桌提示）、本店员工 Room（App 现场刷新）、KDS（工单从等叫移入出餐队列）。
 */
import {
  ERROR_CODES,
  SOCKET_EVENTS,
  type ConsumerSession,
  type Order,
} from "@restaurant/shared";
import { and, eq } from "drizzle-orm";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { emitToConsumerSession, emitToStore } from "../../infra/socket/socket.gateway.js";
import { pushKdsEvent, setSessionKitchenHoldInTx } from "../order/order.index.js";
import { tableSessions } from "../session/table-session.table.js";
import { requireGuestContext } from "./consumer.auth.js";
import { buildConsumerSession } from "./consumer.service.js";

type AffectedOrder = Pick<Order, "id" | "storeId" | "orderNo" | "status">;

export async function callUpConsumerOrders(): Promise<ConsumerSession> {
  const guest = requireGuestContext();
  let affected: AffectedOrder[] = [];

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
          ? "本桌已结账，暂不能起菜；如需帮助请联系服务员"
          : "本次用餐已结束，请重新扫码",
        409,
      );
    }
    affected = await setSessionKitchenHoldInTx(tx, {
      sessionId: guest.sessionId,
      held: false,
      now: new Date(),
    });
  });

  const latest = await buildConsumerSession(guest.sessionId);
  if (affected.length > 0) {
    try {
      emitToConsumerSession(guest.sessionId, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, {
        storeId: guest.storeId,
        sessionId: guest.sessionId,
        status: "OPEN",
        actorGuestId: guest.guestId,
        reason: "CALL_UP",
      });
      emitToStore(guest.storeId, SOCKET_EVENTS.STORE_SESSION_UPDATED, {
        storeId: guest.storeId,
        sessionId: guest.sessionId,
        status: "OPEN",
      });
    } catch {
      // Best-Effort：推送失败不影响已提交的起菜结果，客户端仍有轮询兜底
    }
    for (const order of affected) {
      pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
    }
  }
  return latest;
}