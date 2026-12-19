<script setup lang="ts">
/**
 * 资金日报：按北京自然日与门店查看真实订单及售后调整汇总。
 * 不做班次交接与日结锁定，所有数字来自订单和售后调整记录。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { FUNDS_DAILY_SCOPE_NOTE, ROLE_CODES, type FundsDailyReport } from '@restaurant/shared'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import EChart from '@/shared/charts/EChart.vue'
import { netTrendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApi } from '../api/report.api'

const startDate = ref(todayISO())
const endDate = ref(todayISO())
const storeId = ref('')

const authStore = useAuthStore()
const isCrossStore = computed(() => authStore.hasAnyRole([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]))

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => {
  const all = stores.value ?? []
  if (isCrossStore.value) return all
  const ownId = authStore.user?.storeId
  return ownId ? all.filter((s) => s.id === ownId) : []
})

const { data: report, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['funds-daily-report', startDate.value, endDate.value, storeId.value]),
  queryFn: () => reportApi.fundsDaily({
    startDate: startDate.value,
    endDate: endDate.value,
    ...(storeId.value ? { storeId: storeId.value } : {}),
  }),
})
const data = computed<FundsDailyReport | null>(() => report.value ?? null)

const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')

const trend = computed(() => {
  const totals = new Map<string, number>()
  for (const row of data.value?.rows ?? []) {
    totals.set(row.date, (totals.get(row.date) ?? 0) + row.netAmount)
  }
  return [...totals.entries()]
    .map(([date, netAmount]) => ({ date, netAmount: Math.round(netAmount * 100) / 100 }))
    .sort((a, b) => a.date.localeCompare(b.date))
})
const trendOpt = computed(() => netTrendOption(trend.value))

const byStore = computed(() => {
  const map = new Map<string, {
    storeId: string
    storeName: string
    orderCount: number
    grossAmount: number
    refundAmount: number
    discountAmount: number
    netAmount: number
    adjustmentCount: number
  }>()
  for (const row of data.value?.rows ?? []) {
    const item = map.get(row.storeId) ?? {
      storeId: row.storeId,
      storeName: row.storeName,
      orderCount: 0,
      grossAmount: 0,
      refundAmount: 0,
      discountAmount: 0,
      netAmount: 0,
      adjustmentCount: 0,
    }
    item.orderCount += row.orderCount
    item.grossAmount += row.grossAmount
    item.refundAmount += row.refundAmount
    item.discountAmount += row.discountAmount
    item.netAmount += row.netAmount
    item.adjustmentCount += row.adjustmentCount
    map.set(row.storeId, item)
  }
  return [...map.values()]
    .map((s) => ({
      ...s,
      grossAmount: Math.round(s.grossAmount * 100) / 100,
      refundAmount: Math.round(s.refundAmount * 100) / 100,
      discountAmount: Math.round(s.discountAmount * 100) / 100,
      netAmount: Math.round(s.netAmount * 100) / 100,
    }))
    .sort((a, b) => b.netAmount - a.netAmount)
})

async function onExport() {
  const d = data.value
  if (!d) return
  await exportExcel(`资金日报_${d.range.startDate}_${d.range.endDate}.xlsx`, [
    {
      name: '日报明细',
      headers: ['日期', '门店', '订单数', '原始销售额', '退款/退菜', '折扣', '净销售额', '调整笔数', '客单价'],
      rows: d.rows.map((r) => ({
        日期: r.date,
        门店: r.storeName,
        订单数: r.orderCount,
        原始销售额: r.grossAmount,
        '退款/退菜': r.refundAmount,
        折扣: r.discountAmount,
        净销售额: r.netAmount,
        调整笔数: r.adjustmentCount,
        客单价: r.averageOrderAmount,
      })),
    },
    {
      name: '门店汇总',
      headers: ['门店', '订单数', '原始销售额', '退款/退菜', '折扣', '净销售额', '调整笔数'],
      rows: byStore.value.map((s) => ({
        门店: s.storeName,
        订单数: s.orderCount,
        原始销售额: s.grossAmount,
        '退款/退菜': s.refundAmount,
        折扣: s.discountAmount,
        净销售额: s.netAmount,
        调整笔数: s.adjustmentCount,
      })),
    },
    {
      name: '合计',
      headers: ['指标', '数值'],
      rows: [
        { 指标: '统计区间', 数值: `${d.range.startDate} ~ ${d.range.endDate}` },
        { 指标: '已收款订单数', 数值: d.summary.orderCount },
        { 指标: '原始销售额', 数值: d.summary.grossAmount },
        { 指标: '退款/退菜', 数值: d.summary.refundAmount },
        { 指标: '折扣', 数值: d.summary.discountAmount },
        { 指标: '净销售额', 数值: d.summary.netAmount },
        { 指标: '售后调整笔数', 数值: d.summary.adjustmentCount },
      ],
    },
  ])
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">资金日报</h2>
        <p class="text-xs text-muted-foreground">
          {{ FUNDS_DAILY_SCOPE_NOTE }}。
          <span v-if="!isCrossStore">当前仅展示本店数据。</span>
        </p>
      </div>
      <div class="flex items-center gap-2">
        <Button variant="outline" size="sm" :disabled="isFetching" @click="refetch()">
          {{ isFetching ? '刷新中…' : '刷新' }}
        </Button>
        <Button size="sm" :disabled="!data" @click="onExport">导出 Excel</Button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <label class="text-muted-foreground">开始</label>
      <input v-model="startDate" type="date" class="h-9 rounded-md border bg-background px-2" />
      <label class="text-muted-foreground">结束</label>
      <input v-model="endDate" type="date" class="h-9 rounded-md border bg-background px-2" />
      <select v-model="storeId" class="h-9 rounded-md border bg-background px-2">
        <option value="">{{ isCrossStore ? '全部门店' : '本店' }}</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <span v-if="data" class="text-xs text-muted-foreground">{{ data.range.startDate }} ~ {{ data.range.endDate }}</span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">已收款订单</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ num(data.summary.orderCount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">原始销售额</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(data.summary.grossAmount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">退款/退菜</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold text-destructive">-{{ money(data.summary.refundAmount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">折扣</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold text-destructive">-{{ money(data.summary.discountAmount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">净销售额</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold text-primary">{{ money(data.summary.netAmount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">售后调整</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ num(data.summary.adjustmentCount) }} 笔</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">净额趋势 <span class="text-xs font-normal text-muted-foreground">按北京自然日</span></CardTitle></CardHeader>
        <CardContent>
          <div v-if="trend.length"><EChart :option="trendOpt" :height="260" /></div>
          <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">日报明细 <span class="text-xs font-normal text-muted-foreground">日期 × 门店</span></CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>日期</TableHead>
                <TableHead>门店</TableHead>
                <TableHead class="text-right">订单数</TableHead>
                <TableHead class="text-right">原始销售额</TableHead>
                <TableHead class="text-right">退款/退菜</TableHead>
                <TableHead class="text-right">折扣</TableHead>
                <TableHead class="text-right">净销售额</TableHead>
                <TableHead class="text-right">调整笔数</TableHead>
                <TableHead class="text-right">客单价</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="data.rows.length === 0"><TableCell colspan="9" class="text-center text-muted-foreground">该时段暂无数据</TableCell></TableRow>
              <TableRow v-for="row in data.rows" :key="`${row.date}-${row.storeId}`">
                <TableCell>{{ row.date }}</TableCell>
                <TableCell>{{ row.storeName }}</TableCell>
                <TableCell class="text-right">{{ num(row.orderCount) }}</TableCell>
                <TableCell class="text-right">{{ money(row.grossAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(row.refundAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(row.discountAmount) }}</TableCell>
                <TableCell class="text-right font-medium">{{ money(row.netAmount) }}</TableCell>
                <TableCell class="text-right">{{ num(row.adjustmentCount) }}</TableCell>
                <TableCell class="text-right">{{ money(row.averageOrderAmount) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">门店汇总</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>门店</TableHead>
                <TableHead class="text-right">订单数</TableHead>
                <TableHead class="text-right">原始销售额</TableHead>
                <TableHead class="text-right">退款/退菜</TableHead>
                <TableHead class="text-right">折扣</TableHead>
                <TableHead class="text-right">净销售额</TableHead>
                <TableHead class="text-right">调整笔数</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="byStore.length === 0"><TableCell colspan="7" class="text-center text-muted-foreground">该时段暂无数据</TableCell></TableRow>
              <TableRow v-for="row in byStore" :key="row.storeId">
                <TableCell>{{ row.storeName }}</TableCell>
                <TableCell class="text-right">{{ num(row.orderCount) }}</TableCell>
                <TableCell class="text-right">{{ money(row.grossAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(row.refundAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(row.discountAmount) }}</TableCell>
                <TableCell class="text-right font-medium">{{ money(row.netAmount) }}</TableCell>
                <TableCell class="text-right">{{ num(row.adjustmentCount) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>
  </section>
</template>
