/**
 * 员工代客点单：换票兑换（顾客通道里的唯一一个「公开」写接口）。
 *
 * 身份链条：
 *   员工令牌（App 里） → POST /table-sessions/:id/entry-ticket 签发 ticket（120 秒、一次性）
 *   → App 用 WebView 打开 `{H5 基址}/entry?ticket=…`
 *   → H5 调本接口 POST /consumer/entry/exchange 换出 guestToken（4 小时，带代客员工身份）
 *   → 之后 H5 全用顾客接口（菜单/购物车/下单），服务端凭令牌里的 staffId 把订单归到代客员工。
 *
 * 为什么不让 App 直接拿 guestToken：员工令牌一旦进 WebView（URL、localStorage、日志）就分不清
 * 「员工本人」与「顾客页面」了；换成 ticket 后，WebView 里只有顾客级凭证，权限面最小。
 */
import {
  ERROR_CODES,
  type ConsumerEntryExchangeInput,
  type ConsumerEntryExchangeResult,
} from "@restaurant/shared";
import { eq } from "drizzle-orm";
import { signGuestToken, verifyEntryTicket } from "../../core/auth/guest-jwt.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import { consumerEntryTicketUses } from "./consumer.table.js";
import { sessionRepo } from "../session/table-session.repo.js";

/** 会话状态非 OPEN 时的提示：SETTLED 是「已结账待清台」，和员工换票接口保持同一口径 */
function sessionClosedMessage(status: string): string {
  return status === "SETTLED"
    ? "本桌已结账待清台，请先在 App 重新开台"
    : "本桌会话已结束，请先在 App 重新开台";
}

/**
 * 兑换换票：验签 → 一次性消费 → 会话仍 OPEN → 签发带代客身份的 guestToken。
 * 失败一律提示「回 App 重新点单」，不区分过期/已用/篡改——不给出可试探的信息。
 */
export async function exchangeConsumerEntryTicket(
  input: ConsumerEntryExchangeInput,
): Promise<ConsumerEntryExchangeResult> {
  const claims = verifyEntryTicket(input.ticket);
  if (!claims) {
    throw new BusinessError(
      ERROR_CODES.UNAUTHORIZED,
      "换票已失效，请回到 App 重新发起代客点单",
      401,
    );
  }

  // 一次性消费：并发重复兑换时只有一方能插入成功
  const consumed = await db
    .insert(consumerEntryTicketUses)
    .values({
      jti: claims.jti,
      scope: claims.scope,
      staffId: claims.staffId,
      staffName: claims.staffName,
      storeId: claims.storeId,
      sessionId: claims.sessionId,
    })
    .onConflictDoNothing()
    .returning({ jti: consumerEntryTicketUses.jti });
  if (consumed.length === 0) {
    throw new BusinessError(
      ERROR_CODES.UNAUTHORIZED,
      "换票已被使用，请回到 App 重新发起代客点单",
      401,
    );
  }

  // 票据 120 秒有效，但会话可能在期间被结账/清台
  const session = await sessionRepo.findById(claims.sessionId);
  if (!session || session.storeId !== claims.storeId) {
    throw new BusinessError(
      ERROR_CODES.UNAUTHORIZED,
      "桌台会话不存在，请回到 App 重新发起代客点单",
      401,
    );
  }
  if (session.status !== "OPEN") {
    throw new BusinessError(ERROR_CODES.CONFLICT, sessionClosedMessage(session.status), 409);
  }

  const [store] = await db
    .select({ id: stores.id, name: stores.name })
    .from(stores)
    .where(eq(stores.id, claims.storeId))
    .limit(1);
  if (!store) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  }

  const { token, expiresAt } = signGuestToken({
    guestId: claims.sub,
    storeId: claims.storeId,
    sessionId: claims.sessionId,
    // 代客页面跑在 H5 里，渠道固定 H5；订单来源由 staffId 决定为 STAFF，不看渠道
    channel: "H5",
    staff: { id: claims.staffId, name: claims.staffName },
  });

  return {
    scope: "DINE_IN",
    storeId: claims.storeId,
    storeName: store.name,
    sessionId: claims.sessionId,
    operatorName: claims.staffName,
    guestToken: token,
    guestId: claims.sub,
    expiresAt,
    enterPath: `/s/${claims.sessionId}/menu`,
  };
}
