<script setup lang="ts">
/**
 * 资金日报：按北京自然日与门店查看真实订单及售后调整汇总。
 * 不做班次交接与日结锁定，所有数字来自订单和售后调整记录。
 */
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import {
  FUNDS_DAILY_SCOPE_NOTE,
  ORDER_ADJUSTMENT_TYPE_LABELS,
  PAYMENT_METHOD_LABELS,
  type FundsDailyDetail,
  type FundsDailyDetailsReport,
  type FundsDailyReport,
  type FundsDailyRow,
} from '@restaurant/shared'
import { Button } from '@restaurant/ui'
import { Card, CardContent, CardHeader, CardTitle } from '@restaurant/ui'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { netTrendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { reportApi } from '../api/report.api'
import DeltaBadge from '../components/DeltaBadge.vue'
import { previousRange } from '@/shared/utils/kpi-delta'

const startDate = ref(todayISO())
const endDate = ref(todayISO())
const storeId = ref('')

/** 经营统计口径：默认按数据范围「全部门店」汇总（不跟随顶栏「当前门店」的作业上下文），
 * 本页下拉只做临时下钻；单店账号无需选择，选择器隐藏。 */
/**
 * 可查门店由数据决定：GET /stores 按当前账号数据范围返回（超管/全量财务全部、白名单财务白名单、
 * 门店线所辖门店、空范围空），不按角色重算，避免 orgUnitId 挂点的店长拿到空列表。
 */
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const isCrossStore = computed(() => storeList.value.length > 1)

const { data: report, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['funds-daily-report', startDate.value, endDate.value, storeId.value]),
  queryFn: () => reportApi.fundsDaily({
    startDate: startDate.value,
    endDate: endDate.value,
    ...(storeId.value ? { storeId: storeId.value } : {}),
  }),
})
const data = computed<FundsDailyReport | null>(() => report.value ?? null)

/** 环比：同筛选条件再取「上一等长周期」（单日 → 前一天）。上期无数据/≤0 时徽标显示「—」。 */
const prevRange = computed(() => previousRange(startDate.value, endDate.value))
const { data: prevReport, isPending: prevPending } = useQuery({
  queryKey: computed(() => [
    'funds-daily-report-prev',
    prevRange.value?.startDate ?? '',
    prevRange.value?.endDate ?? '',
    storeId.value,
  ]),
  queryFn: () =>
    reportApi.fundsDaily({
      startDate: prevRange.value!.startDate,
      endDate: prevRange.value!.endDate,
      ...(storeId.value ? { storeId: storeId.value } : {}),
    }),
  enabled: computed(() => prevRange.value !== null),
})
const prev = computed<FundsDailyReport | null>(() => prevReport.value ?? null)
const prevRangeLabel = computed(() =>
  prevRange.value ? `${prevRange.value.startDate} ~ ${prevRange.value.endDate}` : undefined,
)

const activeRow = ref<FundsDailyRow | null>(null)
const detailReport = ref<FundsDailyDetailsReport | null>(null)
const detailLoading = ref(false)
const detailError = ref(false)

// 日报区间或筛选变化后，旧的依据行不再对应当前表格，直接清空避免误读。
watch(data, () => {
  activeRow.value = null
  detailReport.value = null
  detailError.value = false
})

async function openDetails(row: FundsDailyRow) {
  activeRow.value = row
  detailReport.value = null
  detailError.value = false
  detailLoading.value = true
  try {
    detailReport.value = await reportApi.fundsDailyDetails({ date: row.date, storeId: row.storeId })
  } catch {
    detailError.value = true
  } finally {
    detailLoading.value = false
  }
}

async function refreshDetails() {
  if (activeRow.value) await openDetails(activeRow.value)
}

const detailTypeLabel = (row: FundsDailyDetail) =>
  row.kind === 'ORDER' ? '销售订单' : ORDER_ADJUSTMENT_TYPE_LABELS[row.adjustmentType ?? 'REFUND']
const detailStatusText = (row: FundsDailyDetail) =>
  row.kind === 'ORDER' ? (row.status ?? '—') : (ORDER_ADJUSTMENT_TYPE_LABELS[row.adjustmentType ?? 'REFUND'] ?? '—')
const paymentText = (row: FundsDailyDetail) => {
  if (row.kind !== 'ORDER') return '—'
  if (!row.paymentMethod) return '历史订单未记录'
  return `${PAYMENT_METHOD_LABELS[row.paymentMethod]}${row.paidByName ? ` · ${row.paidByName}` : ''}`
}
const signedMoney = (n: number) => `${n >= 0 ? '+' : '-'}${money(Math.abs(n))}`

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
  const sheets = [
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
  ] as Array<{ name: string; headers: string[]; rows: Array<Record<string, string | number>> }>

  if (activeRow.value && detailReport.value) {
    sheets.push({
      name: '日报依据',
      headers: ['日期', '门店', '类型', '时间', '订单号', '桌号', '收款方式', '收款人', '状态/调整类型', '说明', '金额', '净影响', '操作人'],
      rows: detailReport.value.rows.map((r) => ({
        日期: activeRow.value!.date,
        门店: activeRow.value!.storeName,
        类型: detailTypeLabel(r),
        时间: r.occurredAt,
        订单号: r.orderNo,
        桌号: r.tableNo ?? '',
        收款方式: r.kind === 'ORDER' && r.paymentMethod ? (PAYMENT_METHOD_LABELS[r.paymentMethod] ?? '') : '',
        收款人: r.kind === 'ORDER' ? (r.paidByName ?? '') : '',
        '状态/调整类型': detailStatusText(r),
        说明: r.reason ?? '',
        金额: r.amount,
        净影响: r.netEffect,
        操作人: r.operatorName ?? '',
      })),
    })
  }

  await exportExcel(`资金日报_${d.range.startDate}_${d.range.endDate}.xlsx`, sheets)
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
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店</option>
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
          <CardContent>
            <p class="text-2xl font-semibold">{{ num(data.summary.orderCount) }}</p>
            <DeltaBadge :current="data.summary.orderCount" :previous="prev?.summary.orderCount" :previous-text="prev ? num(prev.summary.orderCount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">原始销售额</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ money(data.summary.grossAmount) }}</p>
            <DeltaBadge :current="data.summary.grossAmount" :previous="prev?.summary.grossAmount" :previous-text="prev ? money(prev.summary.grossAmount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">退款/退菜</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold text-destructive">-{{ money(data.summary.refundAmount) }}</p>
            <DeltaBadge :current="data.summary.refundAmount" :previous="prev?.summary.refundAmount" :previous-text="prev ? money(prev.summary.refundAmount) : undefined" :range="prevRangeLabel" inverse :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">折扣</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold text-destructive">-{{ money(data.summary.discountAmount) }}</p>
            <DeltaBadge :current="data.summary.discountAmount" :previous="prev?.summary.discountAmount" :previous-text="prev ? money(prev.summary.discountAmount) : undefined" :range="prevRangeLabel" inverse :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">净销售额</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold text-primary">{{ money(data.summary.netAmount) }}</p>
            <DeltaBadge :current="data.summary.netAmount" :previous="prev?.summary.netAmount" :previous-text="prev ? money(prev.summary.netAmount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
          </CardContent>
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
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="data.rows.length === 0"><TableCell colspan="10" class="text-center text-muted-foreground">该时段暂无数据</TableCell></TableRow>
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
                <TableCell class="whitespace-nowrap text-right">
                  <Button variant="ghost" size="sm" @click="openDetails(row)">查看依据</Button>
                  <RouterLink
                    :to="{ name: 'orders', query: { storeId: row.storeId, from: row.date, to: row.date, paid: '1' } }"
                    class="ml-2 text-xs underline"
                    :title="`看 ${row.storeName} ${row.date} 的订单`"
                  >看订单</RouterLink>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card v-if="activeRow">
        <CardHeader class="pb-2">
          <div class="flex items-center justify-between gap-3">
            <div>
              <CardTitle class="text-sm">日报依据 · {{ activeRow.date }} · {{ activeRow.storeName }}</CardTitle>
              <p class="mt-1 text-xs text-muted-foreground">销售订单按 +金额，售后调整按 -金额；下方汇总与日报行采用同一口径。</p>
            </div>
            <Button variant="outline" size="sm" :disabled="detailLoading" @click="refreshDetails">
              {{ detailLoading ? '加载中…' : '刷新依据' }}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div v-if="detailLoading" class="py-12 text-center text-sm text-muted-foreground">加载依据中…</div>
          <div v-else-if="detailError" class="py-12 text-center text-sm text-destructive">依据加载失败，请重试</div>
          <template v-else-if="detailReport">
            <div class="mb-3 grid gap-2 text-xs md:grid-cols-6">
              <div>订单：<span class="font-medium">{{ num(detailReport.summary.orderCount) }}</span></div>
              <div>原始：<span class="font-medium">{{ money(detailReport.summary.grossAmount) }}</span></div>
              <div>退款/退菜：<span class="font-medium text-destructive">{{ money(detailReport.summary.refundAmount) }}</span></div>
              <div>折扣：<span class="font-medium text-destructive">{{ money(detailReport.summary.discountAmount) }}</span></div>
              <div>净额：<span class="font-medium text-primary">{{ money(detailReport.summary.netAmount) }}</span></div>
              <div>调整：<span class="font-medium">{{ num(detailReport.summary.adjustmentCount) }} 笔</span></div>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>类型</TableHead>
                  <TableHead>时间</TableHead>
                  <TableHead>订单号</TableHead>
                  <TableHead>桌号</TableHead>
                  <TableHead>收款方式 / 收款人</TableHead>
                  <TableHead>状态/调整类型</TableHead>
                  <TableHead>说明</TableHead>
                  <TableHead class="text-right">金额</TableHead>
                  <TableHead class="text-right">净影响</TableHead>
                  <TableHead>操作人</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-if="detailReport.rows.length === 0"><TableCell colspan="10" class="text-center text-muted-foreground">该日报行暂无构成依据</TableCell></TableRow>
                <TableRow v-for="row in detailReport.rows" :key="`${row.kind}-${row.id}`">
                  <TableCell>{{ detailTypeLabel(row) }}</TableCell>
                  <TableCell>{{ row.occurredAt }}</TableCell>
                  <TableCell>{{ row.orderNo }}</TableCell>
                  <TableCell>{{ row.tableNo ?? '—' }}</TableCell>
                  <TableCell>{{ paymentText(row) }}</TableCell>
                  <TableCell>{{ detailStatusText(row) }}</TableCell>
                  <TableCell>{{ row.reason ?? '—' }}</TableCell>
                  <TableCell class="text-right">{{ money(row.amount) }}</TableCell>
                  <TableCell class="text-right font-medium" :class="row.netEffect >= 0 ? 'text-primary' : 'text-destructive'">{{ signedMoney(row.netEffect) }}</TableCell>
                  <TableCell>{{ row.operatorName ?? '—' }}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </template>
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
