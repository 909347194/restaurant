/**
 * 测试全局准备：对测试库执行迁移（restaurant_test）。
 * 前置条件：本机 PostgreSQL 已创建 restaurant_test 库（见 apps/api/README 或根 README）。
 *
 * 注意：globalSetup 与测试 runner 同进程，这里打开的 Redis / PG 连接必须显式关闭，
 * 否则 Vitest 退出时会报 `close timed out after 10000ms`（ioredis TCPWRAP / PG socket 泄漏）。
 */
export default async function setup(): Promise<() => Promise<void>> {
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL =
    process.env.TEST_DATABASE_URL ??
    "postgres://restaurant:restaurant@127.0.0.1:5432/restaurant_test";
  process.env.JWT_SECRET = "test-secret";
  process.env.SUPER_ADMIN_PASSWORD = "Admin@123456";

  const { runMigrations } = await import("../src/infra/db/migrate.js");
  await runMigrations();
  // RBAC 配置表是鉴权的数据源，测试库迁移后必须幂等写入默认配置，
  // 否则 authenticate 取到的有效权限集为空，所有集成测试会被 403 拦截。
  const { seedRbacConfig } = await import("../src/modules/rbac/rbac.service.js");
  await seedRbacConfig();

  return async () => {
    const { closeRedis } = await import("../src/infra/cache/redis.client.js");
    const { pool } = await import("../src/infra/db/client.js");
    try {
      await closeRedis();
    } catch {
      // 退出清理失败不影响测试结果
    }
    try {
      await pool.end();
    } catch {
      // 连接池可能已被测试用例关闭
    }
  };
}