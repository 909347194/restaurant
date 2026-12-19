<script setup lang="ts">
/**
 * 经营概览：全局 KPI + 销售额趋势 + 门店对比，点击下钻到对应业务页。
 * 数据复用销售报表接口（读订单快照，口径与财务报表一致）。
 */
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { ROLE_CODES } from '@restaurant/shared'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import EChart from '@/shared/charts/EChart.vue'
import { storeBarOption, trendOption } from '@/shared/charts/options'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApi } from '@/modules/report/api/report.api'

const router = useRouter()
const authStore = useAuthStore()
/** 经营分析仅财务/超管可见（与后端 /reports 权限一致）；其余角色看快捷入口，避免 403 空图表。 */
const canViewAnalytics = computed(() => authStore.hasAnyRole([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]))
const DAY_MS = 86_400_000
function isoDate(d: Date): string {
  const bj = new Date(d.getTime() + 8 * 3_600_000)
  return `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')}`
}
const today = isoDate(new Date())
const last30 = isoDate(new Date(Date.now() - 29 * DAY_MS))

// 今日 KPI
const { data: todayReport } = useQuery({
  queryKey: ['dashboard-today', today],
  queryFn: () => reportApi.sales({ startDate: today, endDate: today, granularity: 'DAY' }),
  enabled: canViewAnalytics,
})
// 近 30 天趋势
const { data: trendReport } = useQuery({
  queryKey: ['dashboard-trend', last30, today],
  queryFn: () => reportApi.sales({ startDate: last30, endDate: today, granularity: 'DAY' }),
  enabled: canViewAnalytics,
})

const kpi = computed(() => todayReport.value?.summary ?? { orderCount: 0, totalAmount: 0, averageOrderAmount: 0 })
const activeStores = computed(() => todayReport.value?.byStore.length ?? 0)
const trendOpt = computed(() => trendOption(trendReport.value?.trend ?? []))
const storeBarOpt = computed(() => storeBarOption(todayReport.value?.byStore ?? []))

const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')

function goToReports(query?: Record<string, string>) {
  router.push({ name: 'report-sales', query })
}

/** 非财务角色的快捷入口：按角色过滤，避免点到无权页面 */
const shortcuts = computed(() => {
  const all = [
    { name: 'orders', title: '订单管理', desc: '代客下单、收款与状态流转', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ROLE_CODES.STORE_MANAGER, ROLE_CODES.MANAGER, ROLE_CODES.HEAD_CHEF, ROLE_CODES.DEPUTY_HEAD_CHEF] },
    { name: 'store-menu', title: '门店菜品', desc: '查看本店可售菜品与价格', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER, ROLE_CODES.MANAGER, ROLE_CODES.HEAD_CHEF, ROLE_CODES.DEPUTY_HEAD_CHEF] },
    { name: 'kds', title: '后厨大屏', desc: '工单队列与接单出餐', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER, ROLE_CODES.HEAD_CHEF, ROLE_CODES.DEPUTY_HEAD_CHEF] },
  ]
  return all.filter((s) => authStore.hasAnyRole(s.roles))
})
</script>

<template>
  <section class="space-y-4">
    <!-- 财务/超管：经营概览 -->
    <template v-if="canViewAnalytics">
      <div>
        <h2 class="text-lg font-semibold">经营概览</h2>
        <p class="text-xs text-muted-foreground">今日经营快照与近 30 天走势 · 点击指标可下钻明细</p>
      </div>

      <div class="grid gap-3 md:grid-cols-4">
        <Card class="cursor-pointer transition-colors hover:border-primary" @click="goToReports({ startDate: today, endDate: today })">
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">今日营业额</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(kpi.totalAmount) }}</p></CardContent>
        </Card>
        <Card class="cursor-pointer transition-colors hover:border-primary" @click="router.push({ name: 'orders' })">
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">今日订单数</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ num(kpi.orderCount) }}</p></CardContent>
        </Card>
        <Card class="cursor-pointer transition-colors hover:border-primary" @click="goToReports({ startDate: today, endDate: today })">
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">客单价</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(kpi.averageOrderAmount) }}</p></CardContent>
        </Card>
        <Card class="cursor-pointer transition-colors hover:border-primary" @click="goToReports()">
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">活跃门店</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ activeStores }}</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader class="pb-2">
          <div class="flex items-center justify-between">
            <CardTitle class="text-sm">近 30 天销售额趋势</CardTitle>
            <button class="text-xs text-primary hover:underline" @click="goToReports()">查看报表 →</button>
          </div>
        </CardHeader>
        <CardContent>
          <div v-if="trendReport?.trend.length"><EChart :option="trendOpt" :height="280" /></div>
          <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">今日门店销售额</CardTitle></CardHeader>
        <CardContent>
          <div v-if="todayReport?.byStore.length"><EChart :option="storeBarOpt" :height="260" /></div>
          <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
        </CardContent>
      </Card>
    </template>

    <!-- 其余角色：欢迎 + 快捷入口（经营分析为财务职能，不开放，避免 403 空图表） -->
    <template v-else>
      <div>
        <h2 class="text-lg font-semibold">你好，{{ authStore.user?.name }}</h2>
        <p class="text-xs text-muted-foreground">从下方快捷入口开始今天的工作</p>
      </div>
      <div class="grid gap-3 md:grid-cols-3">
        <Card
          v-for="s in shortcuts"
          :key="s.name"
          class="cursor-pointer transition-colors hover:border-primary"
          @click="router.push({ name: s.name })"
        >
          <CardHeader class="pb-1"><CardTitle class="text-sm">{{ s.title }}</CardTitle></CardHeader>
          <CardContent><p class="text-xs text-muted-foreground">{{ s.desc }}</p></CardContent>
        </Card>
      </div>
    </template>
  </section>
</template>
