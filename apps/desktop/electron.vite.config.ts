import { fileURLToPath, URL } from "node:url";

import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * electron-vite 双产物（§5.4）：
 * - main / preload → dist-electron/（preload 必须 CJS，sandbox:true 下不能跑 ESM）
 * - renderer → dist/（Vue3 应用，复用 packages/ui / packages/shared）
 */
export default defineConfig({
  main: {
    define: {
      // 主进程据此拼生产 CSP 的 connect-src（API 域名白名单）
      __API_BASE_URL__: JSON.stringify(process.env.VITE_API_BASE_URL ?? ""),
    },
    plugins: [
      // shared 包入口是 TS 源码，必须打进主进程 bundle，不能作为外部依赖留给 Node 解析
      externalizeDepsPlugin({ exclude: ["@restaurant/shared"] }),
    ],
    resolve: {
      alias: {
        "@ipc": fileURLToPath(new URL("./shared", import.meta.url)),
      },
    },
    build: {
      outDir: "dist-electron",
      rollupOptions: {
        input: {
          index: fileURLToPath(new URL("./electron/main.ts", import.meta.url)),
        },
        // 主进程输出 CJS：electron-updater / electron-log 等 CJS 依赖的具名导入在 ESM 下不兼容
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@ipc": fileURLToPath(new URL("./shared", import.meta.url)),
      },
    },
    build: {
      outDir: "dist-electron",
      // 与主进程共用 dist-electron：不能清空目录，否则会把 index.js 删掉
      emptyOutDir: false,
      rollupOptions: {
        input: {
          preload: fileURLToPath(new URL("./electron/preload.ts", import.meta.url)),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    root,
    // 打包后经 file:// 加载，资源路径必须是相对路径
    base: "./",
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        "@ipc": fileURLToPath(new URL("./shared", import.meta.url)),
      },
    },
    plugins: [vue(), tailwindcss()],
    server: {
      port: 5174,
      strictPort: true,
      // 开发期 /api 代理到本地 api 服务（与 web-management 一致）
      proxy: {
        "/api": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: "dist",
      rollupOptions: {
        input: fileURLToPath(new URL("./index.html", import.meta.url)),
      },
    },
  },
});
