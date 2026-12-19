<script setup lang="ts">
/**
 * 销售报表：财务/超管跨店、门店管理层本店只读，按时间/门店/粒度汇总营收与商品排行。
 * 数据范围由后端 resolveStoreScope 锁定；门店角色的门店下拉只显示本店，避免选到他店触发 403。
 * 图表看趋势/对比/占比，表格看明细，Excel 导出多 sheet。
 * 读订单快照，商品改名不影响历史报表。设计见 docs/design/2026-12-19-后台管理信息架构与数据分析设计.md。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import {
  NET_SCOPE_NOTE,
  REVENUE_SCOPE_NOTE,
  ROLE_CODES,
  SALES_GRANULARITIES,
  type SalesGranularity,
  type SalesReport,
} from '@restaurant/shared'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import EChart from '@/shared/charts/EChart.vue'
import { goodsTopBarOption, storeBarOption, storePieOption, trendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { reportApi } from '../api/report.api'

/** 与后端同口径：日期工具统一按北京自然日切分（见 shared/utils/date.ts）。 */
const startDate = ref(lastNDaysISO(30))
const endDate = ref(todayISO())
const storeId = ref<string>('')
const granularity = ref<SalesGranularity>('DAY')

const authStore = useAuthStore()
/** 财务/超管跨店，门店管理层本店；后端 range 已锁定，前端收敛下拉只是避免误选他店触发 403。 */
const isCrossStore = computed(() => authStore.hasAnyRole([ROLE_CODES.FINANCE, ROLE_CODES.SUPER_ADMIN]))

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => {
  const all = stores.value ?? []
  if (isCrossStore.value) return all
  const ownId = authStore.user?.storeId
  return ownId ? all.filter((s) => s.id === ownId) : []
})

const { data: report, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['sales-report', startDate.value, endDate.value, storeId.value, granularity.value]),
  queryFn: () => reportApi.sales({
    startDate: startDate.value,
    endDate: endDate.value,
    granularity: granularity.value,
    ...(storeId.value ? { storeId: storeId.value } : {}),
  }),
})
const data = computed<SalesReport | null>(() => report.value ?? null)
const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')

const trendOpt = computed(() => trendOption(data.value?.trend ?? []))
const storeBarOpt = computed(() => storeBarOption(data.value?.byStore ?? []))
const storePieOpt = computed(() => storePieOption(data.value?.byStore ?? [], data.value?.summary.totalAmount ?? 0))
const goodsTopOpt = computed(() => goodsTopBarOption(data.value?.byGoods ?? []))

const granularityLabel: Record<SalesGranularity, string> = { DAY: '按日', MONTH: '按月', YEAR: '按年' }

async function onExport() {
  const d = data.value
  if (!d) return
  await exportExcel(`销售报表_${d.range.startDate}_${d.range.endDate}.xlsx`, [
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
        { 指标: '客单价', 数值: d.summary.averageOrderAmount },
      ],
    },
    {
      name: '门店对比',
      headers: ['门店', '订单数', '原始销售额', '退款/退菜', '折扣', '净销售额'],
      rows: d.byStore.map((s) => ({
        门店: s.storeName,
        订单数: s.orderCount,
        原始销售额: s.totalAmount,
        '退款/退菜': s.refundAmount,
        折扣: s.discountAmount,
        净销售额: s.netAmount,
      })),
    },
    {
      name: '商品排行(原始)',
      headers: ['商品（快照）', '单位', '计件', '称重', '原始销售额'],
      rows: d.byGoods.map((g) => ({ '商品（快照）': g.goodsName, 单位: g.unit, 计件: g.quantity, 称重: g.weight, 原始销售额: g.lineAmount })),
    },
    {
      name: '原始销售额趋势',
      headers: ['时间', '订单数', '原始销售额'],
      rows: d.trend.map((p) => ({ 时间: p.label, 订单数: p.orderCount, 原始销售额: p.totalAmount })),
    },
  ])
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">销售报表</h2>
        <p class="text-xs text-muted-foreground">
          {{ REVENUE_SCOPE_NOTE }} · {{ NET_SCOPE_NOTE }}。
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
      <select v-model="granularity" class="h-9 rounded-md border bg-background px-2" aria-label="趋势粒度">
        <option v-for="g in SALES_GRANULARITIES" :key="g" :value="g">{{ granularityLabel[g] }}</option>
      </select>
      <span v-if="data" class="text-xs text-muted-foreground">{{ data.range.startDate }} ~ {{ data.range.endDate }} · 趋势{{ granularityLabel[data.granularity] }}</span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">已收款订单</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ num(data.summary.orderCount) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">原始销售额</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(data.summary.totalAmount) }}</p></CardContent>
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
      </div>

      <p class="text-xs text-muted-foreground">客单价：{{ money(data.summary.averageOrderAmount) }}（按原始销售额 / 已收款订单数）</p>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">原始销售额趋势 <span class="text-xs font-normal text-muted-foreground">不含售后调整 · 按{{ granularityLabel[data.granularity] }}</span></CardTitle></CardHeader>
        <CardContent>
          <div v-if="data.trend.length"><EChart :option="trendOpt" :height="260" /></div>
          <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
        </CardContent>
      </Card>

      <div class="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader class="pb-2"><CardTitle class="text-sm">门店销售额对比 <span class="text-xs font-normal text-muted-foreground">原始销售额</span></CardTitle></CardHeader>
          <CardContent>
            <div v-if="data.byStore.length"><EChart :option="storeBarOpt" :height="260" /></div>
            <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-2"><CardTitle class="text-sm">门店销售额占比 <span class="text-xs font-normal text-muted-foreground">原始销售额</span></CardTitle></CardHeader>
          <CardContent>
            <div v-if="data.byStore.length"><EChart :option="storePieOpt" :height="260" /></div>
            <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">商品销售额 TOP10 <span class="text-xs font-normal text-muted-foreground">原始销售额</span></CardTitle></CardHeader>
        <CardContent>
          <div v-if="data.byGoods.length"><EChart :option="goodsTopOpt" :height="300" /></div>
          <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">门店明细</CardTitle></CardHeader>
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
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="data.byStore.length === 0"><TableCell colspan="6" class="text-center text-muted-foreground">该时段暂无数据</TableCell></TableRow>
              <TableRow v-for="s in data.byStore" :key="s.storeId">
                <TableCell>{{ s.storeName }}</TableCell>
                <TableCell class="text-right">{{ num(s.orderCount) }}</TableCell>
                <TableCell class="text-right">{{ money(s.totalAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(s.refundAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(s.discountAmount) }}</TableCell>
                <TableCell class="text-right font-medium">{{ money(s.netAmount) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">商品排行 <span class="text-xs font-normal text-muted-foreground">按原始销售额前 20，不含售后调整</span></CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>商品（下单快照）</TableHead><TableHead class="text-right">计件</TableHead><TableHead class="text-right">称重</TableHead><TableHead class="text-right">原始销售额</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="data.byGoods.length === 0"><TableCell colspan="4" class="text-center text-muted-foreground">该时段暂无数据</TableCell></TableRow>
              <TableRow v-for="g in data.byGoods" :key="`${g.goodsName}-${g.unit}`">
                <TableCell>{{ g.goodsName }}</TableCell>
                <TableCell class="text-right">{{ g.quantity > 0 ? `${num(g.quantity)} ${g.unit}` : '—' }}</TableCell>
                <TableCell class="text-right">{{ g.weight > 0 ? `${g.weight} ${g.unit}` : '—' }}</TableCell>
                <TableCell class="text-right font-medium">{{ money(g.lineAmount) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>
  </section>
</template>
