<script setup lang="ts">
/**
 * 门店工作台：店长/经理/厨师长等门店管理层视角——只看本店。
 * 关键：不传 storeId，后端 resolveStoreScope 自动把门店职能线锁定在本店子树，
 * 前端不自行拼门店 ID，避免越店查询。数据口径与财务跨店报表一致（读订单快照）。
 */
import { computed } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { ROLE_CODES } from '@restaurant/shared'
import { Card, CardContent, CardHeader, CardTitle } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { trendOption } from '@/shared/charts/options'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import MetricCard from '../components/MetricCard.vue'
import ShortcutGrid, { type Shortcut } from '../components/ShortcutGrid.vue'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApi } from '@/modules/report/api/report.api'

const auth = useAuthStore()
/** 店长可见的额外入口：日结/打印设备属店外管理权限（超管+店长），门店管理层其余角色不展示 */
const isStoreManager = computed(() => auth.hasAnyRole([ROLE_CODES.STORE_MANAGER]))

const today = todayISO()
const last30 = lastNDaysISO(30)

const { data: todayReport } = useQuery({
  queryKey: ['dashboard-store-today', today],
  queryFn: () => reportApi.sales({ startDate: today, endDate: today, granularity: 'DAY' }),
})
const { data: trendReport } = useQuery({
  queryKey: ['dashboard-store-trend', last30, today],
  queryFn: () => reportApi.sales({ startDate: last30, endDate: today, granularity: 'DAY' }),
})

const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')
const hasBusinessToday = computed(() => (todayReport.value?.byStore.length ?? 0) > 0)
const trendOpt = computed(() => trendOption(trendReport.value?.trend ?? []))

const shortcuts = computed<Shortcut[]>(() => [
  { name: 'orders', title: '订单管理', desc: '已收款订单查询与收款审计（店外只读）' },
  { name: 'store-menu', title: '门店菜品', desc: '本店可售菜品与价格' },
  { name: 'stock-inventories', title: '库存台账', desc: '本店库存数量、成本与金额' },
  { name: 'kds', title: '后厨大屏', desc: '工单队列与接单出餐' },
  { name: 'report-sales', title: '本店销售报表', desc: '本店营收趋势与商品排行' },
  { name: 'funds-daily', title: '本店资金日报', desc: '本店按日净额与售后调整汇总' },
  ...(isStoreManager.value
    ? [
        { name: 'store-tables', title: '桌台档案', desc: '配置店内收银台只读消费的桌台' },
        { name: 'finance-settlements', title: '日结单', desc: '本店日结锁定/反结与当日汇总' },
        { name: 'print-tasks', title: '打印任务', desc: '异常确认与补打审批' },
      ]
    : []),
])
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">门店工作台</h2>
      <p class="text-xs text-muted-foreground">本店经营快照 · 数据范围自动限定本店</p>
    </div>

    <div class="grid gap-3 md:grid-cols-4">
      <MetricCard label="今日营业额" :value="money(todayReport?.summary.totalAmount ?? 0)" to="report-sales" />
      <MetricCard label="今日订单" :value="num(todayReport?.summary.orderCount ?? 0)" to="orders" />
      <MetricCard label="今日客单价" :value="money(todayReport?.summary.averageOrderAmount ?? 0)" to="report-sales" />
      <MetricCard
        label="本店营业状态"
        :value="hasBusinessToday ? '营业中' : '暂无数据'"
        :hint="hasBusinessToday ? '今日已有收款订单' : '今日尚无收款订单'"
      />
    </div>

    <Card>
      <CardHeader class="pb-2">
        <div class="flex items-center justify-between">
          <CardTitle class="text-sm">本店近 30 天销售额趋势</CardTitle>
          <button class="text-xs text-primary hover:underline" @click="$router.push({ name: 'report-sales' })">查看报表 →</button>
        </div>
      </CardHeader>
      <CardContent>
        <div v-if="trendReport?.trend.length"><EChart :option="trendOpt" :height="280" /></div>
        <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
      </CardContent>
    </Card>

    <div>
      <h3 class="mb-2 text-sm font-medium">常用入口</h3>
      <ShortcutGrid :items="shortcuts" />
    </div>
  </section>
</template>
