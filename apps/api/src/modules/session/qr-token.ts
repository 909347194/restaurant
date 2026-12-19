/**
 * 桌码签名（《收银端 desktop 设计》D11）：
 * 二维码内容 = storeId + tableId + HMAC 签名，防止「只放桌台 ID」被篡改跨店/换桌。
 *
 * 构造：signature = HMAC-SHA256(QR_TOKEN_SECRET, `${storeId}:${tableId}`) 的 base64url（32 字节 → 43 字符）。
 * 验证：timingSafeEqual 常量时间比较，杜绝时序侧信道；缺失/错配一律 403。
 * 密钥由服务端配置（env.QR_TOKEN_SECRET，生产必填），可轮换——轮换后旧桌码立即失效，需重新发码。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../core/config/env.js";

/** 常量时间比较：长度不等直接 false（不泄露长度差之外的信息亦可接受，签名长度固定）。 */
export function signTableQr(storeId: string, tableId: string): string {
  return createHmac("sha256", env.QR_TOKEN_SECRET).update(`${storeId}:${tableId}`).digest("base64url");
}

/** 校验签名。任何异常/不匹配都返回 false（不区分原因，不给攻击者额外信息）。 */
export function verifyTableQr(storeId: string, tableId: string, signature: string): boolean {
  const expected = Buffer.from(signTableQr(storeId, tableId));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length) return false;
  try {
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
