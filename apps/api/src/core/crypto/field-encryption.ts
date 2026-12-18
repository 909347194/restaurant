/**
 * 字段级加密：工资卡号等 PII 落库前用 AES-256-GCM 加密，读出时透明解密。
 *
 * 设计克制点：
 * - 只在 service 边界加解密，repo / controller / 前端契约都不变（前端仍收发明文）；
 * - 密文带 `v1:` 版本前缀，后续换算法/换密钥可平滑迁移；
 * - 密钥当前从 env 读（生产强制显式配置），KMS 接入位保留在 resolveKey——
 *   未来改成「用 KMS 解出数据密钥」即可，调用方零改动；
 * - 历史明文数据无版本前缀则原样返回，避免一次性 backfill，读出后被更新时自然转密文。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "../config/env.js";

const PREFIX = "v1:";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** 密钥解析入口：接 KMS 时只改这里（换成从 KMS 取明文数据密钥）。 */
function resolveKey(): Buffer {
  return Buffer.from(env.FIELD_ENCRYPTION_KEY, "hex");
}

/** 明文 → 密文：随机 IV，同明文每次密文不同；null 保持 null。 */
export function encryptField(plain: string | null): string | null {
  if (plain === null) return null;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, resolveKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const packed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  return `${PREFIX}${packed.toString("base64")}`;
}

/**
 * 密文 → 明文：校验 GCM tag，密钥不符/密文被篡改会抛错而非返回乱码。
 * 无版本前缀的历史明文原样返回，保证灰度期间可读。
 */
export function decryptField(stored: string | null): string | null {
  if (stored === null) return null;
  if (!stored.startsWith(PREFIX)) return stored;
  const packed = Buffer.from(stored.slice(PREFIX.length), "base64");
  const iv = packed.subarray(0, IV_BYTES);
  const tag = packed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const encrypted = packed.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, resolveKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}
