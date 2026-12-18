import { z } from "zod";

/** 环境变量启动时校验：缺配置直接失败，不等运行到一半才崩（后端规范 8 节） */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().default("postgres://localhost:5432/restaurant"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  JWT_SECRET: z.string().default("dev-only-secret"),
  /** 允许携带凭据（Cookie）跨域访问的前端源，多个用逗号分隔 */
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("环境变量校验失败：", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;

/** CORS 白名单（数组形式，供 cors 中间件使用） */
export const corsOrigins: string[] = env.CORS_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
