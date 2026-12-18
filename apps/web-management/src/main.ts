import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query'
import App from './App.vue'
import router from './router'
import { setupRouterGuard } from './router/guard'
import './styles/main.css'

const app = createApp(App)

// 客户端状态：Pinia（登录身份、界面开关）
const pinia = createPinia()
app.use(pinia)

// 服务端数据：TanStack Query（接口数据、缓存、刷新）
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})
app.use(VueQueryPlugin, { queryClient })

// 守卫需要在 Pinia 激活后注册（显式传 pinia，避免首屏导航时取不到实例）
setupRouterGuard(router, pinia)
app.use(router)

app.mount('#app')
