<script setup lang="ts">
/**
 * 普通员工欢迎页：不进经营工作台，不拉任何业务数据（避免 403 空图表）。
 * 快捷入口按角色过滤——员工能看到什么由 authStore 的角色决定，与路由 meta.roles 同源。
 */
import { computed } from 'vue'
import { ROLE_CODES, STORE_MANAGEMENT_ROLES, type RoleCode } from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import ShortcutGrid, { type Shortcut } from '../components/ShortcutGrid.vue'

const authStore = useAuthStore()

const shortcuts = computed<Shortcut[]>(() => {
  const all: Array<Shortcut & { roles: RoleCode[] }> = [
    { name: 'orders', title: '订单管理', desc: '代客下单、收款与状态流转', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ...STORE_MANAGEMENT_ROLES] },
    { name: 'store-menu', title: '门店菜品', desc: '查看本店可售菜品与价格', roles: [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] },
    { name: 'kds', title: '后厨大屏', desc: '工单队列与接单出餐', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER, ROLE_CODES.HEAD_CHEF, ROLE_CODES.DEPUTY_HEAD_CHEF] },
    { name: 'report-sales', title: '本店销售报表', desc: '本店营收趋势与商品排行', roles: [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] },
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
