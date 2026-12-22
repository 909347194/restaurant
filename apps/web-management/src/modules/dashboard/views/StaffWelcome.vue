<script setup lang="ts">
/**
 * 普通员工欢迎页：不进经营工作台，不拉任何业务数据（避免 403 空图表）。
 * 快捷入口按路由准入过滤（router/access.ts，与守卫、侧边菜单同一函数）——
 * 账号级权限例外授予的页面会被列出，被收回的不会出现，不另写一份角色白名单。
 */
import { computed } from 'vue'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useCanVisit } from '@/router/useCanVisit'
import ShortcutGrid, { type Shortcut } from '../components/ShortcutGrid.vue'

const authStore = useAuthStore()
const canVisit = useCanVisit()

const ALL_SHORTCUTS: Shortcut[] = [
  { name: 'orders', title: '订单管理', desc: '已收款订单查询与收款审计（店外只读）' },
  { name: 'store-menu', title: '门店菜品', desc: '查看本店可售菜品与价格' },
  { name: 'kds', title: '后厨大屏', desc: '工单队列与接单出餐' },
  { name: 'report-sales', title: '本店销售报表', desc: '本店营收趋势与商品排行' },
]
const shortcuts = computed<Shortcut[]>(() => ALL_SHORTCUTS.filter((s) => canVisit(s.name)))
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
