import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query'
import { Toaster, toast } from 'vue-sonner'
import App from './App.vue'
import router from './router'
import { setupRouterGuard } from './router/guard'
import { onApiError } from '@/shared/feedback/api-error'
import 'vue-sonner/style.css'
import './styles/main.css'

// 统一错误提示出口：请求层所有业务错误都经 reportApiError → 这里弹 toast。
// 业务代码只管抛错，不各自写提示；换 UI 库时只改这一处。
onApiError((message) => toast.error(message))

const app = createApp(App)

// 全局 toast 容器（Sonner）：错误提示与操作反馈统一从这里渲染
// eslint-disable-next-line vue/multi-word-component-names -- 第三方库组件名为单词，属外部约定
app.component('Toaster', Toaster)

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
