<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { canAccessRoute } from '@/router/access'
import { adminChildrenRoutes } from '@/router/routes'
import { useStoreContext } from '@/modules/store/store-context'

const authStore = useAuthStore()
const router = useRouter()
const route = useRoute()
/** 顶栏「当前门店」：全站门店运营页共用的作业门店；经营统计/报表页仍按数据范围全部门店汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()

/** 菜单按 group 分组：保持路由表顺序，组只出现一次；未隐藏 + 与路由守卫同一套准入判定（canAccessRoute） */
const menuGroups = computed(() => {
  const groups: Array<{ name: string; items: Array<{ name: string; title: string }> }> = []
  for (const r of adminChildrenRoutes) {
    if (!r.meta?.title || r.meta.hidden) continue
    if (!canAccessRoute(r.meta, authStore)) continue
    const groupName = String(r.meta.group ?? '其他')
    let group = groups.find((g) => g.name === groupName)
    if (!group) {
      group = { name: groupName, items: [] }
      groups.push(group)
    }
    group.items.push({ name: String(r.name), title: String(r.meta.title) })
  }
  return groups
})

/** 面包屑：从当前路由的 matched 里取带 title 的项 */
const breadcrumbs = computed(() => route.matched.filter((m) => m.meta?.title).map((m) => String(m.meta.title)))

async function onLogout() {
  await authStore.logout()
  await router.replace({ name: 'login' })
}
</script>

<template>
  <div class="flex min-h-screen bg-muted/30">
    <aside class="flex w-56 flex-col border-r bg-card">
      <router-link :to="{ name: 'dashboard' }" class="flex h-14 items-center border-b px-4 font-semibold">
        餐饮管理系统
      </router-link>
      <nav class="flex-1 space-y-4 overflow-y-auto p-2">
        <div v-for="group in menuGroups" :key="group.name">
          <div class="px-3 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/70">
            {{ group.name }}
          </div>
          <div class="flex flex-col gap-0.5">
            <router-link
              v-for="m in group.items"
              :key="m.name"
              :to="{ name: m.name }"
              class="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
              active-class="bg-primary/10 font-medium text-primary"
            >{{ m.title }}</router-link>
          </div>
        </div>
      </nav>
    </aside>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-14 items-center justify-between border-b bg-card px-6">
        <nav class="flex items-center gap-1.5 text-sm" aria-label="面包屑">
          <template v-for="(crumb, i) in breadcrumbs" :key="i">
            <span v-if="i > 0" class="text-muted-foreground/50">/</span>
            <span :class="i === breadcrumbs.length - 1 ? 'font-medium' : 'text-muted-foreground'">{{ crumb }}</span>
          </template>
        </nav>
        <div class="flex items-center gap-3 text-sm">
          <label
            v-if="isCrossStore"
            class="flex items-center gap-1.5 text-muted-foreground"
            title="当前门店：作用于门店运营页（订单、库存、采购、日结、打印、售后调整、门店菜品、桌台、交班）；经营报表默认全部门店汇总"
          >
            <span class="text-xs">当前门店</span>
            <select
              v-model="storeId"
              class="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
              aria-label="切换当前门店"
            >
              <option v-if="!route.meta.requireStore" value="">全部门店</option>
              <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <span
            v-else-if="storeList.length === 1"
            class="rounded-md border px-2 py-1 text-xs text-muted-foreground"
            title="当前账号的数据范围仅此一家门店"
          >{{ storeList[0]?.name }}</span>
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
