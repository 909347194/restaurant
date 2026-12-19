import { createRouter, createWebHashHistory } from "vue-router";
import { routes } from "./routes";

/**
 * 路由模式：hash（Electron 打包后以 file:// 加载渲染层，history 模式刷新/深链会 404）。
 * 与 web-management 的 history 不同是有意为之：桌面壳不需要 SEO 与路径美化。
 */
const router = createRouter({
  history: createWebHashHistory(),
  routes,
});

export default router;
