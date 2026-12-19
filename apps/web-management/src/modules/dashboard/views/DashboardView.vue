<script setup lang="ts">
/**
 * 经营概览：全局 KPI + 销售额趋势 + 门店对比，点击下钻到对应业务页。
 * 数据复用销售报表接口（读订单快照，口径与财务报表一致）。
 */
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { ROLE_CODES, STORE_MANAGEMENT_ROLES } from '@restaurant/shared'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import EChart from '@/shared/charts/EChart.vue'
import { storeBarOption, trendOption } from '@/shared/charts/options'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApi } from '@/modules/report/api/report.api'

const router = useRouter()
const authStore = useAuthStore()
/**
 * 经营分析可见 = 财务/超管（跨店）或门店管理层（本店），与后端 /reports 角色口径一致。
 * 数据范围由后端 resolveStoreScope 锁定，门店角色看不到别店；普通员工等看快捷入口，避免 403 空图表。
 */
const canViewAnalytics = computed(() =>
  authStore.hasAnyRole([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES]),
)
/** 跨店视角才显示「门店数」类指标；门店角色只关心本店。 */
const isCrossStore = computed(() => authStore.hasAnyRole([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]))
const scopeLabel = computed(() => (isCrossStore.value ? '全部门店' : '本店'))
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
    { name: 'orders', title: '订单管理', desc: '代客下单、收款与状态流转', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.FINANCE, ...STORE_MANAGEMENT_ROLES] },
    { name: 'store-menu', title: '门店菜品', desc: '查看本店可售菜品与价格', roles: [ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] },
    { name: 'kds', title: '后厨大屏', desc: '工单队列与接单出餐', roles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.STORE_MANAGER, ROLE_CODES.HEAD_CHEF, ROLE_CODES.DEPUTY_HEAD_CHEF] },
    { name: 'report-sales', title: '销售报表', desc: '本店营收趋势与商品排行', roles: [ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN, ...STORE_MANAGEMENT_ROLES] },
  ]
  return all.filter((s) => authStore.hasAnyRole(s.roles))
})
</script>

<template>
  <section class="space-y-4">
    <!-- 财务/超管跨店、门店管理层本店：经营概览（数据范围由后端锁定） -->
    <template v-if="canViewAnalytics">
      <div>
        <h2 class="text-lg font-semibold">经营概览</h2>
        <p class="text-xs text-muted-foreground">{{ scopeLabel }}今日经营快照与近 30 天走势 · 点击指标可下钻明细</p>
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
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">{{ isCrossStore ? '活跃门店' : '本店营业状态' }}</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ isCrossStore ? activeStores : (activeStores > 0 ? '营业中' : '暂无数据') }}</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader class="pb-2">
          <div class="flex items-center justify-between">
            <CardTitle class="text-sm">{{ scopeLabel }}近 30 天销售额趋势</CardTitle>
            <button class="text-xs text-primary hover:underline" @click="goToReports()">查看报表 →</button>
          </div>
        </CardHeader>
        <CardContent>
          <div v-if="trendReport?.trend.length"><EChart :option="trendOpt" :height="280" /></div>
          <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">{{ isCrossStore ? '今日门店销售额' : '今日本店销售额' }}</CardTitle></CardHeader>
        <CardContent>
          <div v-if="todayReport?.byStore.length"><EChart :option="storeBarOpt" :height="260" /></div>
          <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
        </CardContent>
      </Card>
    </template>

    <!-- 普通员工与其他总部职能：欢迎 + 快捷入口（经营分析需财务/超管/门店管理层，避免 403 空图表） -->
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
