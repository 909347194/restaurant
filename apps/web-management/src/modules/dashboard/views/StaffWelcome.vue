<script setup lang="ts">
/**
 * 普通员工欢迎页：不进经营工作台，不拉任何业务数据（避免 403 空图表）。
 * 快捷入口按角色过滤——员工能看到什么由 authStore 的角色决定，与路由 meta.roles 同源。
 */
import { computed } from 'vue'
import { PAGE_ACCESS, PAGE_VISIBILITY, type RoleCode } from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import ShortcutGrid, { type Shortcut } from '../components/ShortcutGrid.vue'

const authStore = useAuthStore()

const shortcuts = computed<Shortcut[]>(() => {
  // 角色清单与路由 meta.roles 同源，避免工作台入口和侧边菜单各写一份白名单
  const all: Array<Shortcut & { roles: readonly RoleCode[] }> = [
    { name: 'orders', title: '订单管理', desc: '已收款订单查询与收款审计（店外只读）', roles: PAGE_VISIBILITY.orders },
    { name: 'store-menu', title: '门店菜品', desc: '查看本店可售菜品与价格', roles: PAGE_VISIBILITY.storeMenu },
    { name: 'kds', title: '后厨大屏', desc: '工单队列与接单出餐', roles: PAGE_VISIBILITY.kds },
    { name: 'report-sales', title: '本店销售报表', desc: '本店营收趋势与商品排行', roles: PAGE_ACCESS.reportSales },
  ]
  return all.filter((s) => authStore.hasAnyRole(s.roles))
})
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">你好，{{ authStore.user?.name }}</h2>
      <p class="text-xs text-muted-foreground">从下方快捷入口开始今天的工作</p>
    </div>
    <ShortcutGrid :items="shortcuts" />
  </section>
</template>
