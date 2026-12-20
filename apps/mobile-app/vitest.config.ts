import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * 员工端单元测试：只测纯函数（日期区间、金额/数量格式化这类"算错了没人看得出来"的逻辑），
 * 不挂 React Native / NativeWind 插件，node 环境即可；组件与交互靠真机/EAS 验收。
 */
export default defineConfig({
  resolve: {
    alias: {
      // 与 tsconfig 的 `@/*` → `./*` 保持一致（App 里 `@/src/...` 指项目根下的 src）
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
