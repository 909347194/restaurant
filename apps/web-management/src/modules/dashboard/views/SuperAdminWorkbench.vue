<script setup lang="ts">
/**
 * 超级管理员工作台：全系统视角——门店/员工规模、今日全店营业额与订单、
 * 近 30 天趋势，以及配置类快捷入口。仅超管角色挂载，接口均为超管可读。
 */
import { computed } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { Card, CardContent, CardHeader, CardTitle } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { trendOption } from '@/shared/charts/options'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import MetricCard from '../components/MetricCard.vue'
import HqInsights from '../components/HqInsights.vue'
import ShortcutGrid, { type Shortcut } from '../components/ShortcutGrid.vue'
import { useCanVisit } from '@/router/useCanVisit'
import { storeApi } from '@/modules/store/api/store.api'
import { employeeApi } from '@/modules/employee/api/employee.api'
import { reportApi } from '@/modules/report/api/report.api'

const today = todayISO()
const last30 = lastNDaysISO(30)

const { data: stores } = useQuery({ queryKey: ['dashboard-stores'], queryFn: () => storeApi.stores() })
const { data: employees } = useQuery({
  queryKey: ['dashboard-employee-count'],
  queryFn: () => employeeApi.list({ page: 1, pageSize: 1 }),
})
const { data: todayReport, isError: todayError } = useQuery({
  queryKey: ['dashboard-super-today', today],
  queryFn: () => reportApi.sales({ startDate: today, endDate: today, granularity: 'DAY' }),
})
const { data: trendReport } = useQuery({
  queryKey: ['dashboard-super-trend', last30, today],
  queryFn: () => reportApi.sales({ startDate: last30, endDate: today, granularity: 'DAY' }),
})

const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')
const trendOpt = computed(() => trendOption(trendReport.value?.trend ?? []))

const shortcuts: Shortcut[] = [
  { name: 'employees', title: '员工管理', desc: '账户、角色与门店归属' },
  { name: 'permission-matrix', title: '权限矩阵', desc: '角色与页面访问口径一览（只读）' },
  { name: 'store-org', title: '组织与门店', desc: '组织树与门店档案' },
  { name: 'store-consumer-brand', title: '门店风格与品牌', desc: '顾客端主题/模板/品牌素材与发布回滚' },
  { name: 'store-goods', title: '品牌商品库', desc: '商品、分类与分发范围' },
  { name: 'store-tables', title: '桌台档案', desc: '店内收银台只读消费的桌台配置' },
  { name: 'stock-purchases', title: '采购入库', desc: '采购建单与审核入库' },
  { name: 'print-tasks', title: '打印任务', desc: '异常确认与补打审批' },
  { name: 'print-template', title: '打印模板', desc: '抬头、页脚与打印份数' },
  { name: 'print-routing', title: '分厨路由', desc: '按分类/单品拆到后厨档口机' },
  { name: 'finance-settlements', title: '日结单', desc: '日结锁定/反结与当日汇总' },
  { name: 'report-sales', title: '销售报表', desc: '全店营收与商品排行' },
]
/** 快捷入口与指标卡下钻统一按路由准入过滤（与守卫、侧边菜单同一函数）：无权限的目标不展示/不跳转 */
const canVisit = useCanVisit()
const visibleShortcuts = computed(() => shortcuts.filter((s) => canVisit(s.name)))
const target = (name: string) => (canVisit(name) ? name : undefined)
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">管理工作台</h2>
      <p class="text-xs text-muted-foreground">全系统经营快照与配置入口 · 数据覆盖全部门店</p>
    </div>

    <p
      v-if="todayError"
      class="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-800"
    >
      今日经营数据加载失败，下方「今日营业额 / 今日订单」可能不是最新值，请稍后刷新重试。
    </p>

    <div class="grid gap-3 md:grid-cols-4">
      <MetricCard label="门店总数" :value="num(stores?.length ?? 0)" :to="target('store-org')" />
      <MetricCard label="在职员工" :value="num(employees?.total ?? 0)" :to="target('employees')" />
      <MetricCard label="今日营业额" :value="money(todayReport?.summary.totalAmount ?? 0)" :to="target('report-sales')" />
      <MetricCard label="今日订单" :value="num(todayReport?.summary.orderCount ?? 0)" :to="target('orders')" />
    </div>

    <HqInsights :today-report="todayReport" :trend-report="trendReport" />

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

    <div>
      <h3 class="mb-2 text-sm font-medium">常用配置</h3>
      <ShortcutGrid :items="visibleShortcuts" />
    </div>
  </section>
</template>
