/**
 * 数据库迁移脚本：按文件名顺序执行 migrations/*.sql，已执行的记录在 schema_migrations 表。
 * 用法：pnpm --filter @restaurant/api db:migrate
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pool } from "./client.js";

const migrationsDir = fileURLToPath(new URL("../../../migrations/", import.meta.url));

export async function runMigrations(): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    const appliedRows = await client.query<{ name: string }>("select name from schema_migrations");
    const applied = new Set(appliedRows.rows.map((r) => r.name));

    const ran: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sqlText = await readFile(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sqlText);
        await client.query("insert into schema_migrations (name) values ($1)", [file]);
        await client.query("COMMIT");
        ran.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`迁移失败 ${file}: ${String(err)}`, { cause: err });
      }
    }
    return ran;
  } finally {
    client.release();
  }
}

const isMain = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url : false;
if (isMain) {
  try {
    const ran = await runMigrations();
    console.warn(ran.length > 0 ? `已执行迁移：${ran.join(", ")}` : "无待执行迁移");
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
