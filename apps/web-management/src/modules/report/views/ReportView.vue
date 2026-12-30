<script setup lang="ts">
/**
 * 销售报表：财务/超管跨店、门店管理层本店只读，按时间/门店/粒度汇总营收与商品排行。
 * 数据范围由后端 resolveStoreScope 锁定；门店角色的门店下拉只显示本店，避免选到他店触发 403。
 * 图表看趋势/对比/占比，表格看明细，Excel 导出多 sheet。
 * 读订单快照，商品改名不影响历史报表。设计见 docs/design/2026-12-19-后台管理信息架构与数据分析设计.md。
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import {
  NET_SCOPE_NOTE,
  REVENUE_SCOPE_NOTE,
  SALES_GRANULARITIES,
  type SalesByHourReport,
  type SalesGranularity,
  type SalesReport,
} from '@restaurant/shared'
import { Button } from '@restaurant/ui'
import { Card, CardContent, CardHeader, CardTitle } from '@restaurant/ui'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { goodsTopBarOption, storeBarOption, storePieOption, trendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { reportApi } from '../api/report.api'
import DeltaBadge from '../components/DeltaBadge.vue'
import { previousRange } from '@/shared/utils/kpi-delta'

/** 与后端同口径：日期工具统一按北京自然日切分（见 shared/utils/date.ts）。 */
const startDate = ref(lastNDaysISO(30))
const endDate = ref(todayISO())
const storeId = ref<string>('')
const granularity = ref<SalesGranularity>('DAY')

/** 经营统计口径：默认按数据范围「全部门店」汇总（不跟随顶栏「当前门店」的作业上下文），
 * 本页下拉只做临时下钻；单店账号无需选择，选择器隐藏。 */
/**
 * 可查门店完全由数据决定：GET /stores 已按当前账号的数据范围收口
 * （超管/全量财务=全部、白名单财务=白名单、门店线=所辖门店、空范围=空），
 * 不按角色重算——否则 orgUnitId 挂点的店长会拿到空列表，被授予例外/被收回的账号也与后端不一致。
 * 指定越界 storeId 后端仍会 403，下拉只展示范围内门店。
 */
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const isCrossStore = computed(() => storeList.value.length > 1)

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

/** 时段分布：与主报表同筛选条件，固定按北京时间小时（独立查询，不阻塞主报表） */
const {
  data: byHourData,
  isPending: byHourPending,
  isError: byHourError,
} = useQuery({
  queryKey: computed(() => ['sales-by-hour', startDate.value, endDate.value, storeId.value]),
  queryFn: () => reportApi.salesByHour({
    startDate: startDate.value,
    endDate: endDate.value,
    ...(storeId.value ? { storeId: storeId.value } : {}),
  }),
})
const byHour = computed<SalesByHourReport | null>(() => byHourData.value ?? null)
const byHourMax = computed(() => Math.max(1, ...(byHour.value?.hours.map((h) => h.totalAmount) ?? [0])))
const byHourPeak = computed(() => {
  const list = byHour.value?.hours ?? []
  let best = list[0]
  for (const h of list) if (h.totalAmount > (best?.totalAmount ?? 0)) best = h
  return best && best.totalAmount > 0 ? best : null
})
const compactMoney = (n: number) => (n >= 10000 ? `¥${(n / 10000).toFixed(1)}万` : `¥${n.toFixed(0)}`)

/**
 * 环比：同一筛选条件下再取「上一等长周期」（如 12-01~12-30 → 11-01~11-30）。
 * 只是二次请求同一接口，报表口径与接口完全一致，不给后端加并行口径；
 * 上期无数据/上期 ≤ 0 时徽标显示「—」（无基期），不编造涨幅。
 */
const prevRange = computed(() => previousRange(startDate.value, endDate.value))
const { data: prevReport, isPending: prevPending } = useQuery({
  queryKey: computed(() => [
    'sales-report-prev',
    prevRange.value?.startDate ?? '',
    prevRange.value?.endDate ?? '',
    storeId.value,
    granularity.value,
  ]),
  queryFn: () =>
    reportApi.sales({
      startDate: prevRange.value!.startDate,
      endDate: prevRange.value!.endDate,
      granularity: granularity.value,
      ...(storeId.value ? { storeId: storeId.value } : {}),
    }),
  enabled: computed(() => prevRange.value !== null),
})
const prev = computed<SalesReport | null>(() => prevReport.value ?? null)
const prevRangeLabel = computed(() =>
  prevRange.value ? `${prevRange.value.startDate} ~ ${prevRange.value.endDate}` : undefined,
)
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
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店</option>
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
          <CardContent>
            <p class="text-2xl font-semibold">{{ num(data.summary.orderCount) }}</p>
            <DeltaBadge :current="data.summary.orderCount" :previous="prev?.summary.orderCount" :previous-text="prev ? num(prev.summary.orderCount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">原始销售额</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ money(data.summary.totalAmount) }}</p>
            <DeltaBadge :current="data.summary.totalAmount" :previous="prev?.summary.totalAmount" :previous-text="prev ? money(prev.summary.totalAmount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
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
      </div>

      <p class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>客单价：{{ money(data.summary.averageOrderAmount) }}（按原始销售额 / 已收款订单数）</span>
        <DeltaBadge :current="data.summary.averageOrderAmount" :previous="prev?.summary.averageOrderAmount" :previous-text="prev ? money(prev.summary.averageOrderAmount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
      </p>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">原始销售额趋势 <span class="text-xs font-normal text-muted-foreground">不含售后调整 · 按{{ granularityLabel[data.granularity] }}</span></CardTitle></CardHeader>
        <CardContent>
          <div v-if="data.trend.length"><EChart :option="trendOpt" :height="260" /></div>
          <div v-else class="py-16 text-center text-sm text-muted-foreground">该时段暂无数据</div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <CardTitle class="text-sm">
              时段分布 <span class="text-xs font-normal text-muted-foreground">按北京时间下单小时 · 原始销售额</span>
            </CardTitle>
            <span v-if="byHourPeak" class="text-xs text-muted-foreground">
              高峰：<span class="font-semibold text-foreground">{{ byHourPeak.hour }}:00–{{ byHourPeak.hour + 1 }}:00</span>
              （{{ compactMoney(byHourPeak.totalAmount) }} · {{ byHourPeak.orderCount }} 单）
            </span>
          </div>
        </CardHeader>
        <CardContent class="space-y-4">
          <div v-if="byHourPending" class="py-12 text-center text-sm text-muted-foreground">加载中…</div>
          <div v-else-if="byHourError" class="py-12 text-center text-sm text-destructive">加载失败</div>
          <template v-else-if="byHour">
            <div class="flex items-end gap-[2px] sm:gap-1" role="img" aria-label="24 小时营业额分布">
              <div
                v-for="h in byHour.hours"
                :key="h.hour"
                class="flex min-w-0 flex-1 flex-col items-center gap-1"
                :title="`${h.hour}:00–${h.hour + 1}:00 营业额 ¥${h.totalAmount.toFixed(2)} · ${h.orderCount} 单`"
              >
                <div class="flex h-28 w-full items-end overflow-hidden rounded-t bg-muted/40">
                  <div
                    class="w-full rounded-t transition-all"
                    :class="byHourPeak?.hour === h.hour ? 'bg-primary' : h.totalAmount > 0 ? 'bg-primary/45' : ''"
                    :style="{ height: `${h.totalAmount > 0 ? Math.max(4, Math.round((h.totalAmount / byHourMax) * 100)) : 0}%` }"
                  />
                </div>
                <span class="text-[10px] tabular-nums text-muted-foreground">{{ h.hour }}</span>
              </div>
            </div>
            <div class="grid gap-2 sm:grid-cols-3">
              <div
                v-for="p in byHour.periods"
                :key="p.key"
                class="rounded-md border px-3 py-2"
                :class="p.key === 'OTHER' ? 'bg-muted/20' : 'bg-card'"
              >
                <div class="flex items-baseline justify-between gap-2">
                  <span class="text-sm font-medium">{{ p.label }} <span class="text-xs font-normal text-muted-foreground">{{ p.range }}</span></span>
                  <span class="text-sm font-semibold tabular-nums">{{ p.sharePct }}%</span>
                </div>
                <p class="mt-1 text-xs text-muted-foreground tabular-nums">
                  营业额 {{ money(p.totalAmount) }} · {{ num(p.orderCount) }} 单
                </p>
              </div>
            </div>
            <p class="text-[11px] text-muted-foreground">
              口径与上方汇总一致：已收款订单原始销售额（total_amount），按北京时间下单小时归桶；三段合计 = 全部 24 小时。
            </p>
          </template>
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
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="data.byStore.length === 0"><TableCell colspan="7" class="text-center text-muted-foreground">该时段暂无数据</TableCell></TableRow>
              <TableRow v-for="s in data.byStore" :key="s.storeId">
                <TableCell>{{ s.storeName }}</TableCell>
                <TableCell class="text-right">{{ num(s.orderCount) }}</TableCell>
                <TableCell class="text-right">{{ money(s.totalAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(s.refundAmount) }}</TableCell>
                <TableCell class="text-right text-destructive">-{{ money(s.discountAmount) }}</TableCell>
                <TableCell class="text-right font-medium">{{ money(s.netAmount) }}</TableCell>
                <TableCell class="text-right">
                  <RouterLink
                    :to="{ name: 'orders', query: { storeId: s.storeId, from: startDate, to: endDate, paid: '1' } }"
                    class="text-xs underline"
                    :title="`看 ${s.storeName} 该时段的订单`"
                  >看订单</RouterLink>
                </TableCell>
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
