/**
 * 顾客游客令牌（JWT HS256，零依赖实现）：
 * - 只装匿名身份：sub=guestId、storeId、sessionId；不装员工 userId/角色；
 * - 与员工 JWT_SECRET 使用不同密钥 GUEST_JWT_SECRET，且 typ="guest"；
 * - 不绑定 tableId：换台/并台后令牌继续有效，桌号从会话实时读取；
 * - 会话结束/清台由服务端按会话状态兜底校验。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CONSUMER_ENTRY_TICKET_TTL_SECONDS,
  CONSUMER_GUEST_TOKEN_TTL_SECONDS,
  CONSUMER_STORE_INQUIRY_TOKEN_TTL_SECONDS,
  isConsumerClientPlatform,
  type ConsumerClientPlatform,
} from "@restaurant/shared";
import { env } from "../config/env.js";

export interface GuestTokenClaims {
  sub: string;
  storeId: string;
  sessionId: string;
  typ: "guest";
  /** 可选：已登录会员 id（登录后下单写入 member_id） */
  mid?: string;
  /** 可选：客户端渠道（缺省视为 H5，兼容旧令牌）；决定订单 source 与 client_platform */
  channel?: ConsumerClientPlatform;
  /**
   * 可选：代客员工（只有员工换票兑换来的令牌才有）。
   * 有这两个字段 = 代客单：订单 source=STAFF、created_by=该员工，且免门店「顾客扫码点单」总开关。
   */
  staffId?: string;
  staffName?: string;
  iat: number;
  exp: number;
}

/** 换票凭证（typ=entry_ticket）：一次性、120 秒、只能换指定会话的游客凭证 */
export interface EntryTicketClaims {
  typ: "entry_ticket";
  /** 一次性键：兑换成功即在 consumer_entry_ticket_uses 落一行，重复兑换即失效 */
  jti: string;
  scope: "DINE_IN";
  sub: string;
  storeId: string;
  sessionId: string;
  staffId: string;
  staffName: string;
  iat: number;
  exp: number;
}

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

function sign(data: string): string {
  return createHmac("sha256", env.GUEST_JWT_SECRET).update(data).digest("base64url");
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function signGuestToken(input: {
  guestId: string;
  storeId: string;
  sessionId: string;
  memberId?: string | null;
  channel?: ConsumerClientPlatform;
  staff?: { id: string; name: string } | null;
}): {
  token: string;
  expiresAt: string;
} {
  const iat = nowSeconds();
  const exp = iat + CONSUMER_GUEST_TOKEN_TTL_SECONDS;
  const claims: GuestTokenClaims = {
    sub: input.guestId,
    storeId: input.storeId,
    sessionId: input.sessionId,
    typ: "guest",
    ...(input.memberId ? { mid: input.memberId } : {}),
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.staff ? { staffId: input.staff.id, staffName: input.staff.name } : {}),
    iat,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const token = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** 校验游客令牌；任何异常一律返回 null（不区分原因，避免给攻击者信息） */
export function verifyGuestToken(token: string): GuestTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;

  const expected = Buffer.from(sign(`${header}.${payload}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Partial<GuestTokenClaims>;
    if (
      claims.typ !== "guest" ||
      typeof claims.sub !== "string" ||
      typeof claims.storeId !== "string" ||
      typeof claims.sessionId !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds() ||
      (claims.mid !== undefined && typeof claims.mid !== "string") ||
      (claims.channel !== undefined && !isConsumerClientPlatform(claims.channel)) ||
      (claims.staffId !== undefined && typeof claims.staffId !== "string") ||
      (claims.staffName !== undefined && typeof claims.staffName !== "string")
    ) {
      return null;
    }
    return claims as GuestTokenClaims;
  } catch {
    return null;
  }
}

/**
 * 签发员工换票（typ=entry_ticket）。
 *
 * 与 guestToken 共用 GUEST_JWT_SECRET，但 typ 不同、校验函数不同，两者不能互相冒用：
 * - ticket 只能被 /consumer/entry/exchange 兑换一次，换不出别的会话，换不出员工身份；
 * - guestToken 不能当 ticket 用（typ 不匹配），ticket 也不能当 guestToken 用（同上）。
 */
export function signEntryTicket(input: {
  jti: string;
  guestId: string;
  storeId: string;
  sessionId: string;
  staffId: string;
  staffName: string;
}): { ticket: string; expiresAt: string } {
  const iat = nowSeconds();
  const exp = iat + CONSUMER_ENTRY_TICKET_TTL_SECONDS;
  const claims: EntryTicketClaims = {
    typ: "entry_ticket",
    jti: input.jti,
    scope: "DINE_IN",
    sub: input.guestId,
    storeId: input.storeId,
    sessionId: input.sessionId,
    staffId: input.staffId,
    staffName: input.staffName,
    iat,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const ticket = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
  return { ticket, expiresAt: new Date(exp * 1000).toISOString() };
}

/** 校验换票凭证；任何异常一律返回 null（不区分原因） */
export function verifyEntryTicket(ticket: string): EntryTicketClaims | null {
  const parts = ticket.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;

  const expected = Buffer.from(sign(`${header}.${payload}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Partial<EntryTicketClaims>;
    if (
      claims.typ !== "entry_ticket" ||
      claims.scope !== "DINE_IN" ||
      typeof claims.jti !== "string" ||
      typeof claims.sub !== "string" ||
      typeof claims.storeId !== "string" ||
      typeof claims.sessionId !== "string" ||
      typeof claims.staffId !== "string" ||
      typeof claims.staffName !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds()
    ) {
      return null;
    }
    return claims as EntryTicketClaims;
  } catch {
    return null;
  }
}


/** 门店咨询令牌（typ=store_inquiry）：仅允许访问本人本线程的售前咨询接口 */
export interface StoreInquiryTokenClaims {
  typ: "store_inquiry";
  sub: string;
  storeId: string;
  threadId: string;
  mid?: string;
  channel?: ConsumerClientPlatform;
  iat: number;
  exp: number;
}

export function signStoreInquiryToken(input: {
  guestId: string;
  storeId: string;
  threadId: string;
  memberId?: string | null;
  channel?: ConsumerClientPlatform;
}): { token: string; expiresAt: string } {
  const iat = nowSeconds();
  const exp = iat + CONSUMER_STORE_INQUIRY_TOKEN_TTL_SECONDS;
  const claims: StoreInquiryTokenClaims = {
    typ: "store_inquiry",
    sub: input.guestId,
    storeId: input.storeId,
    threadId: input.threadId,
    ...(input.memberId ? { mid: input.memberId } : {}),
    ...(input.channel ? { channel: input.channel } : {}),
    iat,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const token = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** 校验门店咨询令牌；任何异常返回 null */
export function verifyStoreInquiryToken(token: string): StoreInquiryTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;
  const expected = Buffer.from(sign(`${header}.${payload}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Partial<StoreInquiryTokenClaims>;
    if (
      claims.typ !== "store_inquiry" ||
      typeof claims.sub !== "string" ||
      typeof claims.storeId !== "string" ||
      typeof claims.threadId !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds() ||
      (claims.mid !== undefined && typeof claims.mid !== "string") ||
      (claims.channel !== undefined && !isConsumerClientPlatform(claims.channel))
    ) {
      return null;
    }
    return claims as StoreInquiryTokenClaims;
  } catch {
    return null;
  }
}
