import { z } from "zod";

/** 开发环境字段加密密钥（32 字节 hex）；生产必须显式覆盖，占位待接 KMS */
const DEV_FIELD_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/** 环境变量启动时校验：缺配置直接失败，不等运行到一半才崩（后端规范 8 节） */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().default("postgres://restaurant:restaurant@127.0.0.1:5432/restaurant"),
  REDIS_URL: z.string().default("redis://127.0.0.1:6379"),
  JWT_SECRET: z.string().default("dev-only-secret"),
  /** access token 有效期（秒），默认 15 分钟 */
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(15 * 60),
  /** 种子脚本创建初始超级管理员时使用的初始密码（仅首次启动用） */
  SUPER_ADMIN_PASSWORD: z.string().min(8).default("Admin@123456"),
  /** 允许携带凭据（Cookie）跨域访问的前端源，多个用逗号分隔 */
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  /** 登录防爆破：单 IP+工号在窗口期内的最大尝试次数 */
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  /** 桌码签名密钥（D11：qr_token = storeId + tableId + HMAC 签名，防篡改）；生产必填，可轮换 */
  QR_TOKEN_SECRET: z.string().min(16).default("dev-only-qr-token-secret"),
  /** 敏感字段（工资卡号）AES-256-GCM 加密密钥：32 字节 hex；生产必填，后续由 KMS 注入 */
  FIELD_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "字段加密密钥须为 32 字节 hex")
    .default(DEV_FIELD_KEY),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("环境变量校验失败：", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

// 生产环境安全底线：不允许使用默认 JWT 密钥
if (parsed.data.NODE_ENV === "production" && parsed.data.JWT_SECRET === "dev-only-secret") {
  console.error("生产环境必须显式配置 JWT_SECRET，禁止使用默认开发密钥");
  process.exit(1);
}
if (parsed.data.NODE_ENV === "production" && parsed.data.QR_TOKEN_SECRET === "dev-only-qr-token-secret") {
  console.error("生产环境必须显式配置 QR_TOKEN_SECRET，禁止使用默认开发密钥");
  process.exit(1);
}
if (parsed.data.NODE_ENV === "production" && parsed.data.FIELD_ENCRYPTION_KEY === DEV_FIELD_KEY) {
  console.error("生产环境必须显式配置 FIELD_ENCRYPTION_KEY，禁止使用默认开发密钥");
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;

/** CORS 白名单（数组形式，供 cors 中间件使用） */
export const corsOrigins: string[] = env.CORS_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
