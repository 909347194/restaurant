import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    // 真机 App 的 WebView 需要通过局域网 IP 打开 /kds/entry，不能只监听 localhost
    host: true,
    port: 5173,
    // 开发期代理到本地 api 服务，路径与后端 /api/{API_VERSION} 对齐
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      // KDS 实时通道（Socket.IO）：开发期同样走同源代理，与线上 Nginx 的 /socket.io 转发对齐
      '/socket.io': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    // echarts / xlsx 已拆成独立异步 chunk：只在图表页挂载、点导出时下载，不进首屏。
    // 首屏 index 约 295 kB（gzip 98 kB）；echarts 约 575 kB（gzip 195 kB）、xlsx 约 418 kB（gzip 140 kB）。
    // 二者是模块化引入后的必要体积，按需加载已达成，故把 Vite 通用 500 kB 警告阈值上调到 600 kB。
    chunkSizeWarningLimit: 600,
  },
})
