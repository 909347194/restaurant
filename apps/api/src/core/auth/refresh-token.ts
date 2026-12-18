/**
 * refresh token：高熵不透明随机串（非 JWT），只存 sha256 哈希到库；
 * 即使数据库泄露也无法反推可用令牌。请求时只经 HttpOnly Cookie 传递。
 */
import { createHash, randomBytes } from "node:crypto";

const REFRESH_TOKEN_BYTES = 48;

export function generateRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
