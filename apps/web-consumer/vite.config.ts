import { fileURLToPath, URL } from "node:url";

import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// /api 与 /socket.io 由 Vite 代理到本机 API（dev 与 preview 共用同一份配置）
const apiProxy = {
  "/api": {
    target: "http://localhost:3000",
    changeOrigin: true,
  },
  "/socket.io": {
    target: "http://localhost:3000",
    changeOrigin: true,
    ws: true,
  },
};

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5175,
    proxy: apiProxy,
  },
  // 云主机真机调试用：先 vite build 再 vite preview，WebView 首屏只拉一个打包后的 JS（~200KB），
  // 不再经隧道逐个拉几十个开发模块（5MB+、几十秒，一次性换票 ticket 只有 120 秒）
  preview: {
    port: 5175,
    host: true,
    allowedHosts: true,
    proxy: apiProxy,
  },
});
