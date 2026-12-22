import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vitest/config";

// 管理端单元测试：只测纯逻辑（准入判定等），不挂 Vue/Tailwind 插件，node 环境即可
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
