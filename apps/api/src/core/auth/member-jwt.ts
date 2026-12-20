/**
 * 顾客会员账号令牌（JWT HS256，零依赖实现）：
 * - sub=memberId、typ="member"、provider（WECHAT 等）；
 * - 与员工 JWT_SECRET / 游客 GUEST_JWT_SECRET 使用独立密钥 CUSTOMER_MEMBER_JWT_SECRET；
 * - 只用于「我的」「我的订单」与扫码时带入会员身份，不能用于点单（点单仍走会话令牌）。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CONSUMER_MEMBER_TOKEN_TTL_SECONDS,
  type AuthProvider,
} from "@restaurant/shared";
import { env } from "../config/env.js";

export interface MemberTokenClaims {
  sub: string;
  typ: "member";
  provider: AuthProvider;
  iat: number;
  exp: number;
}

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

function sign(data: string): string {
  return createHmac("sha256", env.CUSTOMER_MEMBER_JWT_SECRET).update(data).digest("base64url");
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function signMemberToken(input: { memberId: string; provider: AuthProvider }): {
  token: string;
  expiresAt: string;
} {
  const iat = nowSeconds();
  const exp = iat + CONSUMER_MEMBER_TOKEN_TTL_SECONDS;
  const claims: MemberTokenClaims = {
    sub: input.memberId,
    typ: "member",
    provider: input.provider,
    iat,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const token = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** 校验会员令牌；任何异常一律返回 null（不区分原因） */
export function verifyMemberToken(token: string): MemberTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;

  const expected = Buffer.from(sign(`${header}.${payload}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<MemberTokenClaims>;
    if (
      claims.typ !== "member" ||
      typeof claims.sub !== "string" ||
      typeof claims.provider !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds()
    ) {
      return null;
    }
    return claims as MemberTokenClaims;
  } catch {
    return null;
  }
}
