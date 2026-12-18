/**
 * access token（JWT HS256，零依赖实现）：
 * - 只装身份（sub=userId、ver=tokenVersion），不装权限；权限由服务端请求时查表；
 * - tokenVersion 与 users.token_version 比对：停用/注销/重置密码后旧令牌立即失效；
 * - 有效期短（默认 15 分钟），过期由 refresh token（HttpOnly Cookie）续期。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

export interface AccessTokenClaims {
  /** 用户 ID */
  sub: string;
  /** 用户令牌版本（与 users.token_version 比对） */
  ver: number;
  typ: "access";
  iat: number;
  exp: number;
}

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

function sign(data: string): string {
  return createHmac("sha256", env.JWT_SECRET).update(data).digest("base64url");
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function signAccessToken(userId: string, tokenVersion: number): string {
  const iat = nowSeconds();
  const claims: AccessTokenClaims = {
    sub: userId,
    ver: tokenVersion,
    typ: "access",
    iat,
    exp: iat + env.ACCESS_TOKEN_TTL_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`)}`;
}

/** 校验签名、类型与有效期；任何异常一律返回 null（不区分原因，避免给攻击者信息） */
export function verifyAccessToken(token: string): AccessTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;

  const expected = Buffer.from(sign(`${header}.${payload}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<AccessTokenClaims>;
    if (
      claims.typ !== "access" ||
      typeof claims.sub !== "string" ||
      typeof claims.ver !== "number" ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowSeconds()
    ) {
      return null;
    }
    return claims as AccessTokenClaims;
  } catch {
    return null;
  }
}
