<script setup lang="ts">
/**
 * 财务工作台：跨店视角——今日营业额/净销售额、近 30 天趋势、在职月薪合计。
 * 成本相关指标因缺采购/库存/BOM 数据，明确显示「待接入」，不造假数据。
 * 仅财务角色挂载（超管优先渲染 SuperAdminWorkbench），接口均为财务可读。
 */
import { computed } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import EChart from '@/shared/charts/EChart.vue'
import { trendOption } from '@/shared/charts/options'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import MetricCard from '../components/MetricCard.vue'
import ShortcutGrid, { type Shortcut } from '../components/ShortcutGrid.vue'
import { financeApi } from '@/modules/finance/api/finance.api'
import { reportApi } from '@/modules/report/api/report.api'

const today = todayISO()
const last30 = lastNDaysISO(30)

const { data: todayReport } = useQuery({
  queryKey: ['dashboard-finance-today', today],
  queryFn: () => reportApi.sales({ startDate: today, endDate: today, granularity: 'DAY' }),
})
const { data: payroll } = useQuery({
  queryKey: ['dashboard-payroll'],
  queryFn: () => financeApi.payroll(),
})
const { data: trendReport } = useQuery({
  queryKey: ['dashboard-finance-trend', last30, today],
  queryFn: () => reportApi.sales({ startDate: last30, endDate: today, granularity: 'DAY' }),
})

const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')
const trendOpt = computed(() => trendOption(trendReport.value?.trend ?? []))

const shortcuts: Shortcut[] = [
  { name: 'report-sales', title: '销售报表', desc: '原始销售额与净销售额' },
  { name: 'funds-daily', title: '资金日报', desc: '跨店按日净额与售后调整汇总' },
  { name: 'finance-adjustments', title: '售后调整', desc: '退款、退菜与折扣登记' },
  { name: 'finance-payroll', title: '薪资核算', desc: '在职员工月薪汇总' },
  { name: 'report-cost', title: '成本分析', desc: '食材成本与毛利（待接入）' },
  { name: 'orders', title: '订单管理', desc: '已收款订单与状态' },
]
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">财务工作台</h2>
      <p class="text-xs text-muted-foreground">跨店经营与人力成本快照 · 数据覆盖全部门店</p>
    </div>

    <div class="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
      <MetricCard
        label="今日营业额"
        :value="money(todayReport?.summary.totalAmount ?? 0)"
        hint="原始销售额"
        to="report-sales"
      />
      <MetricCard
        label="今日净销售额"
        :value="money(todayReport?.summary.netAmount ?? 0)"
        :hint="`退折 ${money((todayReport?.summary.refundAmount ?? 0) + (todayReport?.summary.discountAmount ?? 0))}`"
        to="finance-adjustments"
      />
      <MetricCard label="今日客单价" :value="money(todayReport?.summary.averageOrderAmount ?? 0)" to="report-sales" />
      <MetricCard label="在职员工" :value="num(payroll?.totalEmployees ?? 0)" to="finance-payroll" />
      <MetricCard label="在职月薪合计" :value="money(payroll?.totalMonthlySalary ?? 0)" to="finance-payroll" />
    </div>

    <Card>
      <CardHeader class="pb-2">
        <div class="flex items-center justify-between">
          <CardTitle class="text-sm">近 30 天全店销售额趋势</CardTitle>
          <button class="text-xs text-primary hover:underline" @click="$router.push({ name: 'report-sales' })">查看报表 →</button>
        </div>
      </CardHeader>
      <CardContent>
        <div v-if="trendReport?.trend.length"><EChart :option="trendOpt" :height="280" /></div>
        <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
      </CardContent>
    </Card>

    <Card class="border-dashed">
      <CardHeader class="pb-1"><CardTitle class="text-sm">成本与毛利</CardTitle></CardHeader>
      <CardContent><p class="text-xs text-muted-foreground">待接入 · 依赖采购、库存与 BOM 数据，当前不展示估算值。</p></CardContent>
    </Card>

    <div>
      <h3 class="mb-2 text-sm font-medium">常用入口</h3>
      <ShortcutGrid :items="shortcuts" />
    </div>
  </section>
</template>
