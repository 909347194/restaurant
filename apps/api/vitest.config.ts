import { defineConfig } from "vitest/config";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://restaurant:restaurant@127.0.0.1:5432/restaurant_test";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    // 集成测试共用同一个测试库：串行执行，避免互相清表干扰
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET: "test-secret",
      CUSTOMER_MEMBER_JWT_SECRET: "test-member-secret",
      SUPER_ADMIN_PASSWORD: "Admin@123456",
      ACCESS_TOKEN_TTL_SECONDS: "900",
      LOGIN_RATE_LIMIT_MAX: "100000",
    },
  },
});
