import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/login/LoginView.vue'),
      meta: { requiresAuth: false },
    },
    {
      path: '/',
      component: () => import('@/layouts/BasicLayout.vue'),
      meta: { requiresAuth: true },
      children: [
        { path: '', redirect: { name: 'home' } },
        {
          path: 'home',
          name: 'home',
          component: () => import('@/views/home/HomeView.vue'),
        },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: { name: 'home' } },
  ],
})

// TODO(鉴权): 接入后端 /v1/auth/me 后，在此守卫中校验登录态并读取
// 身份上下文（角色、数据范围），跳转逻辑按组织与权限设计文档落地。
router.beforeEach(async (to) => {
  if (to.meta.requiresAuth === false) return true
  return true
})

export default router
