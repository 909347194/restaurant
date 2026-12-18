<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { adminChildrenRoutes } from '@/router/routes'

const authStore = useAuthStore()
const router = useRouter()

// 菜单由路由表过滤派生：未隐藏 + 当前身份有任一可见角色
const menus = computed(() =>
  adminChildrenRoutes
    .filter((r) => r.meta?.title && !r.meta.hidden)
    .filter((r) => authStore.hasAnyRole(r.meta?.roles))
    .map((r) => ({ name: String(r.name), title: String(r.meta?.title) })),
)

async function onLogout() {
  await authStore.logout()
  await router.replace({ name: 'login' })
}
</script>

<template>
  <div class="flex min-h-screen bg-muted/30">
    <aside class="w-56 border-r bg-card">
      <div class="flex h-14 items-center border-b px-4 font-semibold">餐饮管理系统</div>
      <nav class="flex flex-col gap-1 p-2">
        <router-link
          v-for="m in menus"
          :key="m.name"
          :to="{ name: m.name }"
          class="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
          active-class="bg-primary/10 font-medium text-primary"
        >{{ m.title }}</router-link>
      </nav>
    </aside>

    <div class="flex flex-1 flex-col">
      <header class="flex h-14 items-center justify-between border-b bg-card px-6">
        <span class="text-sm font-medium">管理后台</span>
        <div class="flex items-center gap-3 text-sm">
          <span class="text-muted-foreground">{{ authStore.user?.name }}</span>
          <button class="rounded-md border px-3 py-1 text-xs hover:bg-muted" @click="onLogout">
            退出登录
          </button>
        </div>
      </header>
      <main class="flex-1 p-6">
        <router-view />
      </main>
    </div>
  </div>
</template>
