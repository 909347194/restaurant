import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query'
import App from './App.vue'
import router from './router'
import { setUnauthorizedHandler } from '@/shared/adapters/http'
import { useGuestStore } from '@/stores/guest'
import './styles/main.css'

// 让 iOS Safari 对按钮 :active 按压反馈生效（空监听即可，不阻塞滚动）
document.addEventListener('touchstart', () => {}, { passive: true })

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: true,
      retry: false,
    },
  },
})

const app = createApp(App)
const pinia = createPinia()

app.use(pinia)
app.use(VueQueryPlugin, { queryClient })
app.use(router)

let unauthorizedHandling = false
setUnauthorizedHandler(() => {
  // 页面并发查询可能同时 401：只清理/跳转一次
  if (unauthorizedHandling) return
  unauthorizedHandling = true
  const guest = useGuestStore()
  guest.clearCurrent()
  queryClient.clear()
  const reset = () => {
    window.setTimeout(() => {
      unauthorizedHandling = false
    }, 1000)
  }
  // 首页探活发现已结束的旧凭证时，只清理并留在首页，不把用户甩到“页面已过期”页
  if (router.currentRoute.value.path === '/') {
    reset()
    return
  }
  void router.replace({ path: '/scan', query: { expired: '1' } }).finally(reset)
})

app.mount('#app')
