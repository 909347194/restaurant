<script setup lang="ts">
/**
 * 成本分析：店外管理端只读。
 * 食材成本来自 API 内收款/退菜业务事件写入的库存流水，人员成本来自在职员工月薪；
 * 五个操作面之间不直连，本页只消费 API 聚合结果，不在前端拼成本。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { COST_SCOPE_NOTE, ROLE_CODES, type CostReport } from '@restaurant/shared'
import { Button, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { costTrendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApi } from '../api/report.api'

const startDate = ref(lastNDaysISO(30))
const endDate = ref(todayISO())
const storeId = ref('')

const auth = useAuthStore()
/** 财务/超管跨店，门店管理层本店；后端 range 已锁定，前端收敛下拉避免误选他店触发 403 */
const isCrossStore = computed(() => auth.hasAnyRole([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]))
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => {
  const all = stores.value ?? []
  if (isCrossStore.value) return all
  const ownId = auth.user?.storeId
  return ownId ? all.filter((s) => s.id === ownId) : []
})

const { data: report, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['cost-report', startDate.value, endDate.value, storeId.value]),
  queryFn: () =>
    reportApi.cost({
      startDate: startDate.value,
      endDate: endDate.value,
      ...(storeId.value ? { storeId: storeId.value } : {}),
    }),
})
const data = computed<CostReport | null>(() => report.value ?? null)
const money = (n: number) => `¥${n.toFixed(2)}`
const pct = (n: number) => `${n.toFixed(2)}%`
const trendOpt = computed(() => costTrendOption(data.value?.trend ?? []))

async function onExport() {
  const d = data.value
  if (!d) return
  await exportExcel(`成本分析_${d.range.startDate}_${d.range.endDate}.xlsx`, [
    {
      name: '汇总',
      headers: ['指标', '数值'],
      rows: [
        { 指标: '统计区间', 数值: `${d.range.startDate} ~ ${d.range.endDate}` },
        { 指标: '已收款订单数', 数值: d.summary.orderCount },
        { 指标: '原始销售额', 数值: d.summary.totalAmount },
        { 指标: '退款/退菜', 数值: d.summary.refundAmount },
        { 指标: '折扣', 数值: d.summary.discountAmount },
        { 指标: '净销售额', 数值: d.summary.netAmount },
        { 指标: '食材成本', 数值: d.summary.goodsCost },
        { 指标: '人员成本', 数值: d.summary.laborCost },
        { 指标: '毛利', 数值: d.summary.grossProfit },
        { 指标: '成本率(%)', 数值: d.summary.costRate },
      ],
    },
    {
      name: '门店对比',
      headers: ['门店', '订单数', '净销售额', '食材成本', '人员成本', '毛利', '成本率(%)'],
      rows: d.byStore.map((s) => ({
        门店: s.storeName,
        订单数: s.orderCount,
        净销售额: s.netAmount,
        食材成本: s.goodsCost,
        人员成本: s.laborCost,
        毛利: s.grossProfit,
        '成本率(%)': s.costRate,
      })),
    },
    {
      name: '成本趋势',
      headers: ['日期', '净销售额', '食材成本', '人员成本(日均)', '毛利'],
      rows: d.trend.map((p) => ({
        日期: p.label,
        净销售额: p.netAmount,
        食材成本: p.goodsCost,
        '人员成本(日均)': p.laborCost,
        毛利: p.grossProfit,
      })),
    },
  ])
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">成本分析</h2>
        <p class="text-xs text-muted-foreground">
          {{ COST_SCOPE_NOTE }}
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
      <div class="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">净销售额</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold text-primary">{{ money(data.summary.netAmount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">食材成本</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(data.summary.goodsCost) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">人员成本</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(data.summary.laborCost) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">毛利</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(data.summary.grossProfit) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">成本率</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ pct(data.summary.costRate) }}</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader class="pb-2">
          <CardTitle class="text-sm">
            成本趋势 <span class="text-xs font-normal text-muted-foreground">净销售额 vs 食材成本 · 按北京自然日</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div v-if="data.trend.length"><EChart :option="trendOpt" :height="260" /></div>
          <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">门店成本对比</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>门店</TableHead>
                <TableHead class="text-right">订单数</TableHead>
                <TableHead class="text-right">净销售额</TableHead>
                <TableHead class="text-right">食材成本</TableHead>
                <TableHead class="text-right">人员成本</TableHead>
                <TableHead class="text-right">毛利</TableHead>
                <TableHead class="text-right">成本率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="s in data.byStore" :key="s.storeId">
                <TableCell>{{ s.storeName }}</TableCell>
                <TableCell class="text-right">{{ s.orderCount }}</TableCell>
                <TableCell class="text-right">{{ money(s.netAmount) }}</TableCell>
                <TableCell class="text-right">{{ money(s.goodsCost) }}</TableCell>
                <TableCell class="text-right">{{ money(s.laborCost) }}</TableCell>
                <TableCell class="text-right">{{ money(s.grossProfit) }}</TableCell>
                <TableCell class="text-right">{{ pct(s.costRate) }}</TableCell>
              </TableRow>
              <TableRow v-if="data.byStore.length === 0">
                <TableCell colspan="7" class="text-center text-muted-foreground">该时段暂无数据</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <p class="text-xs text-muted-foreground">
        数据来源：食材成本取自库存 SALE/RETURN 流水（由收款与退菜业务事件写入），人员成本取自在职员工月薪；本页不直接连接任何店内操作端。
      </p>
    </template>
  </section>
</template>
