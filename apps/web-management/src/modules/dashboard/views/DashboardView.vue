<script setup lang="ts">
/**
 * 工作台入口（薄分发器）：只做角色判定，按优先级渲染对应工作台。
 *
 * 优先级：超管 → 财务 → 门店管理层 → 普通员工。角色是并集，一个人可能身兼多角，
 * 用优先级给出唯一工作台；每个工作台组件自己拉自己数据，不挂载就不发请求，
 * 从根上杜绝「财务角色请求超管接口拿到 403 空图表」这类问题。
 *
 * 注意：这里只决定「显示哪个工作台」，真正的越权拦截在后端各模块 requireRoles，
 * 前端分发是体验层，不是安全边界。
 */
import { computed } from 'vue'
import { ROLE_CODES, STORE_MANAGEMENT_ROLES } from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import SuperAdminWorkbench from './SuperAdminWorkbench.vue'
import FinanceWorkbench from './FinanceWorkbench.vue'
import StoreWorkbench from './StoreWorkbench.vue'
import StaffWelcome from './StaffWelcome.vue'

const authStore = useAuthStore()

type Workbench = 'super' | 'finance' | 'store' | 'staff'
const workbench = computed<Workbench>(() => {
  if (authStore.hasAnyRole([ROLE_CODES.SUPER_ADMIN])) return 'super'
  if (authStore.hasAnyRole([ROLE_CODES.FINANCE])) return 'finance'
  if (authStore.hasAnyRole([...STORE_MANAGEMENT_ROLES])) return 'store'
  return 'staff'
})
</script>

<template>
  <SuperAdminWorkbench v-if="workbench === 'super'" />
  <FinanceWorkbench v-else-if="workbench === 'finance'" />
  <StoreWorkbench v-else-if="workbench === 'store'" />
  <StaffWelcome v-else />
</template>
