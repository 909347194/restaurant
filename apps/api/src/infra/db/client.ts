/**
 * 数据库基础设施：连接池 + Drizzle 实例 + schema 汇总。
 * 连接串来自 env.DATABASE_URL；测试使用 restaurant_test 库（见 vitest 配置）。
 */
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { env } from "../../core/config/env.js";
import * as schema from "./schema.js";

// date 类型（OID 1082）原样按 'YYYY-MM-DD' 字符串返回，避免被转成 Date 带来的时区偏移
pg.types.setTypeParser(1082, (value: string) => value);

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL });

export const db = drizzle(pool, { schema });

/** 进程退出时关闭连接池（server.ts 优雅关闭调用） */
export async function closeDb(): Promise<void> {
  await pool.end();
}
