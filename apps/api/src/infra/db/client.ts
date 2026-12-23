/**
 * 数据库基础设施：连接池 + Drizzle 实例 + schema 汇总。
 * 连接串来自 env.DATABASE_URL；测试使用 restaurant_test 库（见 vitest 配置）。
 */
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { env } from "../../core/config/env.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import * as schema from "./schema.js";

// date 类型（OID 1082）原样按 'YYYY-MM-DD' 字符串返回，避免被转成 Date 带来的时区偏移
pg.types.setTypeParser(1082, (value: string) => value);

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
  idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
  statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
});

// 空闲连接被数据库/网络断开时 pg 会发 error 事件；不监听会导致进程崩溃。
pool.on("error", (err) => {
  pinoLogger.error({ err }, "postgres idle client error");
});

export const db = drizzle(pool, { schema });

/** 进程退出时关闭连接池（server.ts 优雅关闭调用） */
export async function closeDb(): Promise<void> {
  await pool.end();
}
