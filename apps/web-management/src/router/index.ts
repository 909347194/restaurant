import { createRouter, createWebHistory } from 'vue-router'
import { routes } from './routes'

/**
 * 路由模式：history（《客户端工程规范》§7）。
 * 部署到 Nginx 时必须配置 try_files 兜底，否则刷新子路由 404：
 *   location / { try_files $uri $uri/ /index.html; }
 */
const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
})

export default router
