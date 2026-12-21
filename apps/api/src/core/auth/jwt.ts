/**
 * access token（JWT HS256，零依赖实现）：
 * - 只装身份（sub=userId、ver=tokenVersion），不装权限；权限由服务端请求时查表；
 * - tokenVersion 与 users.token_version 比对：停用/注销/重置密码后旧令牌立即失效；
 * - 有效期短（默认 15 分钟），过期由 refresh token（HttpOnly Cookie）续期。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

/**
 * access token 来源标记（门店菜品写接口硬拦 + 多端写操作来源审计）：
 * - 「桌面端登录会话家族」（登录时 client=desktop-cashier：收银台 POS / 店长工作台 / 后厨屏共用）
 *   签发的 access token 带 `src: "desktop-workbench"`；
 * - 「员工 App 登录会话家族」（client=mobile-app）签发的 access token 带 `src: "mobile-app"`；
 * - web 登录、刷新得到的 access token 不带该声明（保持载荷不变，写操作来源记 web）；
 * - 来源由服务端按 refresh_tokens.client 写入令牌，客户端无法自行声明。
 */
export const ACCESS_TOKEN_SOURCE = Object.freeze({
  DESKTOP_WORKBENCH: "desktop-workbench",
  MOBILE_APP: "mobile-app",
} as const);
export type AccessTokenSource = (typeof ACCESS_TOKEN_SOURCE)[keyof typeof ACCESS_TOKEN_SOURCE];

const KNOWN_SOURCES: ReadonlySet<string> = new Set(Object.values(ACCESS_TOKEN_SOURCE));

export interface AccessTokenClaims {
  /** 用户 ID */
  sub: string;
  /** 用户令牌版本（与 users.token_version 比对） */
  ver: number;
  typ: "access";
  /** 来源标记：桌面端会话才有；web 令牌无此字段 */
  src?: AccessTokenSource;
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

export interface SignAccessTokenOptions {
  /** 来源标记；缺省不写入载荷（web 令牌字节级不变） */
  source?: AccessTokenSource;
}

export function signAccessToken(
  userId: string,
  tokenVersion: number,
  options: SignAccessTokenOptions = {},
): string {
  const iat = nowSeconds();
  const claims: AccessTokenClaims = {
    sub: userId,
    ver: tokenVersion,
    typ: "access",
    ...(options.source ? { src: options.source } : {}),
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
      claims.exp <= nowSeconds() ||
      (claims.src !== undefined && (typeof claims.src !== "string" || !KNOWN_SOURCES.has(claims.src)))
    ) {
      return null;
    }
    return claims as AccessTokenClaims;
  } catch {
    return null;
  }
}
