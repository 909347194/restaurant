/**
 * App 内嵌后厨看板：换票签发 + 一次性兑换。
 *
 * 身份链条（与代客点单同一安全口径，权限面更小）：
 *   员工 App 登录令牌 → POST /kds/embed-ticket 签发一次性 ticket（120 秒）
 *   → App WebView 打开 `{managementAppUrl}/kds/entry?ticket=…`
 *   → Web 调公开接口 POST /kds/embed-session 兑换只读 KDS 令牌（8 小时、锁本店）
 *   → KDS 页面/Socket 只用该令牌读工单与配置；员工令牌不进入 WebView。
 */
import { randomUUID } from "node:crypto";
import {
  ERROR_CODES,
  type KdsEmbedSession,
  type KdsEmbedTicket,
} from "@restaurant/shared";
import { eq } from "drizzle-orm";
import {
  signKdsEmbedTicket,
  signKdsEmbedToken,
  verifyKdsEmbedTicket,
} from "../../core/auth/kds-embed-jwt.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { consumeRateLimit } from "../../core/middleware/rate-limit.js";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.service.js";
import { stores } from "../store/store.table.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { kdsEmbedTicketUses } from "./kds.table.js";

/** 管理端站内相对路径：App 只做 base + path 拼接，不解析内容 */
export function buildKdsEntryPath(ticket: string): string {
  return `/kds/entry?ticket=${encodeURIComponent(ticket)}`;
}

const INVALID_ENTRY_MESSAGE = "后厨入口已失效，请返回门店重新进入后厨";

async function currentOperator(): Promise<{
  id: string;
  name: string;
  tokenVersion: number;
}> {
  const userId = getContext().userId;
  if (!userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前员工", 401);
  const state = await getAuthState(userId);
  if (!state || state.status !== "ACTIVE") {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已停用", 401);
  }
  return {
    id: state.authUser.id,
    name: state.authUser.name,
    tokenVersion: state.tokenVersion,
  };
}

/**
 * 签发内嵌看板换票：门店须在当前员工数据范围内（路由层已校验 KDS_ACCESS 与改密）。
 * 员工身份只从登录态取，不接受请求体传入。
 */
export async function issueKdsEmbedTicket(input: {
  storeId: string;
}): Promise<KdsEmbedTicket> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);

  const operator = await currentOperator();
  const { ticket, expiresAt } = signKdsEmbedTicket({
    jti: randomUUID(),
    userId: operator.id,
    tokenVersion: operator.tokenVersion,
    storeId: input.storeId,
    staffName: operator.name,
  });
  return {
    storeId: input.storeId,
    ticket,
    expiresAt,
    entryPath: buildKdsEntryPath(ticket),
  };
}

/**
 * 兑换内嵌看板只读会话（公开接口，按 IP 限流防试票）。
 * 验签 → 一次性消费 → 员工仍有效 → 门店存在 → 签发只读 KDS 令牌。
 * 失败一律同一句提示，不区分过期/已用/篡改，避免给出可试探信息。
 */
export async function exchangeKdsEmbedTicket(
  input: { ticket: string },
  clientIp: string,
): Promise<KdsEmbedSession> {
  const limit = await consumeRateLimit("kds-embed-exchange", clientIp, 30, 60_000);
  if (!limit.allowed) {
    throw new BusinessError(ERROR_CODES.RATE_LIMITED, "操作过于频繁，请稍后再试", 429);
  }

  const claims = verifyKdsEmbedTicket(input.ticket);
  if (!claims) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, INVALID_ENTRY_MESSAGE, 401);
  }

  // 一次性消费：并发重复兑换只有一方能插入成功
  const consumed = await db
    .insert(kdsEmbedTicketUses)
    .values({
      jti: claims.jti,
      storeId: claims.storeId,
      userId: claims.sub,
    })
    .onConflictDoNothing()
    .returning({ jti: kdsEmbedTicketUses.jti });
  if (consumed.length === 0) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, INVALID_ENTRY_MESSAGE, 401);
  }

  const state = await getAuthState(claims.sub);
  if (!state || state.status !== "ACTIVE" || state.tokenVersion !== claims.ver) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, INVALID_ENTRY_MESSAGE, 401);
  }

  const [store] = await db
    .select({ id: stores.id, name: stores.name })
    .from(stores)
    .where(eq(stores.id, claims.storeId))
    .limit(1);
  if (!store) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);
  }

  const { token, expiresAt } = signKdsEmbedToken({
    userId: claims.sub,
    tokenVersion: claims.ver,
    storeId: claims.storeId,
    staffName: claims.staffName,
  });

  return {
    token,
    expiresAt,
    storeId: store.id,
    storeName: store.name,
  };
}
