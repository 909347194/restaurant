/**
 * 员工代客点单：换票签发（员工侧）。
 *
 * 放在 session 模块而不是 consumer 模块，是为了避开循环依赖：
 * consumer 侧的兑换服务要用 sessionRepo / 会话状态，session 侧不应该反过来依赖 consumer 服务。
 * 两边只在 core/auth/guest-jwt.ts 上相遇（同一个 GUEST_JWT_SECRET、不同 typ）。
 */
import { randomUUID } from "node:crypto";
import {
  ERROR_CODES,
  type TableSessionEntryTicket,
  type TableSessionStatus,
} from "@restaurant/shared";
import { signEntryTicket } from "../../core/auth/guest-jwt.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { getContext } from "../../core/context/als.js";
import { getAuthState } from "../employee/employee.index.js";
import { getTableSession } from "./table-session.service.js";

/** H5 站内相对路径：App 只做 base + path 拼接，不解析内容 */
export function buildConsumerEntryPath(ticket: string): string {
  return `/entry?ticket=${encodeURIComponent(ticket)}`;
}

function sessionClosedMessage(status: TableSessionStatus): string {
  return status === "SETTLED"
    ? "本桌已结账待清台，请先重新开台再代客点单"
    : "本桌会话已结束，请先重新开台再代客点单";
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const userId = getContext().userId;
  if (!userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前员工", 401);
  const state = await getAuthState(userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  return { id: state.authUser.id, name: state.authUser.name };
}

/**
 * 签发代客点单换票：会话须 OPEN（数据范围校验复用 getTableSession）。
 * 员工身份从当前登录态取，不接受请求体传入——否则可冒名点单。
 */
export async function issueTableSessionEntryTicket(id: string): Promise<TableSessionEntryTicket> {
  const session = await getTableSession(id);
  if (session.status !== "OPEN") {
    throw new BusinessError(ERROR_CODES.CONFLICT, sessionClosedMessage(session.status), 409);
  }
  const operator = await currentOperator();
  const { ticket, expiresAt } = signEntryTicket({
    jti: randomUUID(),
    // 换出来的游客 id：一个员工一次代客会话一个 guestId，和顾客扫码的 guestId 同性质
    guestId: randomUUID(),
    storeId: session.storeId,
    sessionId: session.id,
    staffId: operator.id,
    staffName: operator.name,
  });
  return {
    storeId: session.storeId,
    sessionId: session.id,
    tableName: session.tableName,
    ticket,
    expiresAt,
    entryPath: buildConsumerEntryPath(ticket),
  };
}
