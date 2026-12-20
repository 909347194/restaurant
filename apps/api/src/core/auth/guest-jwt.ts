/**
 * 顾客游客令牌（JWT HS256，零依赖实现）：
 * - 只装匿名身份：sub=guestId、storeId、sessionId；不装员工 userId/角色；
 * - 与员工 JWT_SECRET 使用不同密钥 GUEST_JWT_SECRET，且 typ="guest"；
 * - 不绑定 tableId：换台/并台后令牌继续有效，桌号从会话实时读取；
 * - 会话结束/清台由服务端按会话状态兜底校验。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CONSUMER_GUEST_TOKEN_TTL_SECONDS,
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
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<GuestTokenClaims>;
    if (
      claims.typ !== "guest" ||
      typeof claims.sub !== "string" ||
      typeof claims.storeId !== "string" ||
      typeof claims.sessionId !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds() ||
      (claims.mid !== undefined && typeof claims.mid !== "string") ||
      (claims.channel !== undefined && !isConsumerClientPlatform(claims.channel))
    ) {
      return null;
    }
    return claims as GuestTokenClaims;
  } catch {
    return null;
  }
}