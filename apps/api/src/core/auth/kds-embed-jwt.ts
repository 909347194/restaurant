/**
 * App 内嵌后厨看板凭证（JWT HS256，零依赖实现，与顾客令牌共用 GUEST_JWT_SECRET）：
 * - 换票（typ=kds_embed_ticket）：120 秒、一次性，只能兑换指定门店的看板会话；
 * - 看板会话（typ=kds_embed）：只读、锁定本店、仅可访问 KDS 接口/实时事件，8 小时有效；
 * - 与员工 access token（JWT_SECRET、typ=access）物理隔离：员工令牌不进 WebView，
 *   看板令牌也不能调用任何员工/管理端接口；与 guest/entry_ticket 的 typ 互斥，不能互相冒用。
 *
 * 看板令牌携带用户 tokenVersion：员工停用/注销/改密后，后端校验即失效（与员工 access token 同口径）。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  KDS_EMBED_TICKET_TTL_SECONDS,
  KDS_EMBED_TOKEN_TTL_SECONDS,
} from "@restaurant/shared";
import { env } from "../config/env.js";

export interface KdsEmbedTicketClaims {
  typ: "kds_embed_ticket";
  /** 一次性键：兑换成功即在 kds_embed_ticket_uses 落一行，重复兑换即失效 */
  jti: string;
  /** 签票员工 id */
  sub: string;
  /** 签票时的员工 tokenVersion：兑换时再核对，员工被停用/改密后旧票立即失效 */
  ver: number;
  storeId: string;
  staffName: string;
  iat: number;
  exp: number;
}

export interface KdsEmbedTokenClaims {
  typ: "kds_embed";
  sub: string;
  ver: number;
  storeId: string;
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

export function signKdsEmbedTicket(input: {
  jti: string;
  userId: string;
  tokenVersion: number;
  storeId: string;
  staffName: string;
}): { ticket: string; expiresAt: string } {
  const iat = nowSeconds();
  const exp = iat + KDS_EMBED_TICKET_TTL_SECONDS;
  const claims: KdsEmbedTicketClaims = {
    typ: "kds_embed_ticket",
    jti: input.jti,
    sub: input.userId,
    ver: input.tokenVersion,
    storeId: input.storeId,
    staffName: input.staffName,
    iat,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const ticket = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
  return { ticket, expiresAt: new Date(exp * 1000).toISOString() };
}

export function verifyKdsEmbedTicket(ticket: string): KdsEmbedTicketClaims | null {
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
    ) as Partial<KdsEmbedTicketClaims>;
    if (
      claims.typ !== "kds_embed_ticket" ||
      typeof claims.jti !== "string" ||
      typeof claims.sub !== "string" ||
      typeof claims.ver !== "number" ||
      typeof claims.storeId !== "string" ||
      typeof claims.staffName !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds()
    ) {
      return null;
    }
    return claims as KdsEmbedTicketClaims;
  } catch {
    return null;
  }
}

export function signKdsEmbedToken(input: {
  userId: string;
  tokenVersion: number;
  storeId: string;
  staffName: string;
}): { token: string; expiresAt: string } {
  const iat = nowSeconds();
  const exp = iat + KDS_EMBED_TOKEN_TTL_SECONDS;
  const claims: KdsEmbedTokenClaims = {
    typ: "kds_embed",
    sub: input.userId,
    ver: input.tokenVersion,
    storeId: input.storeId,
    staffName: input.staffName,
    iat,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const token = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

export function verifyKdsEmbedToken(token: string): KdsEmbedTokenClaims | null {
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
    ) as Partial<KdsEmbedTokenClaims>;
    if (
      claims.typ !== "kds_embed" ||
      typeof claims.sub !== "string" ||
      typeof claims.ver !== "number" ||
      typeof claims.storeId !== "string" ||
      typeof claims.staffName !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds()
    ) {
      return null;
    }
    return claims as KdsEmbedTokenClaims;
  } catch {
    return null;
  }
}
