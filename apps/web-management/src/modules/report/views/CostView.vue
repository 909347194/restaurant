<script setup lang="ts">
/**
 * 成本分析：店外管理端只读。
 * 食材成本来自 API 内收款/退菜业务事件写入的库存流水，人员成本来自在职员工月薪；
 * 五个操作面之间不直连，本页只消费 API 聚合结果，不在前端拼成本。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { COST_DAYS_PER_MONTH, COST_SCOPE_NOTE, type CostReport } from '@restaurant/shared'
import { Button, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { costTrendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { reportApi } from '../api/report.api'
import DeltaBadge from '../components/DeltaBadge.vue'
import { previousRange } from '@/shared/utils/kpi-delta'

const startDate = ref(lastNDaysISO(30))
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
/** 三个率都以净销售额为分母：没有营业额时比率没有意义，显示「—」而不是 0%，也不做环比。 */
const curHasSales = computed(() => (data.value?.summary.netAmount ?? 0) > 0)
const prevHasSales = computed(() => (prev.value?.summary.netAmount ?? 0) > 0)
const showRate = (net: number, rate: number) => (net > 0 ? pct(rate) : '—')

/** 区间天数：与后端按北京自然日数天数一致（含首尾两天）。 */
const rangeDays = computed(() => {
  const r = data.value?.range
  if (!r) return 0
  const ms =
    Date.parse(`${r.endDate}T00:00:00+08:00`) - Date.parse(`${r.startDate}T00:00:00+08:00`)
  return Math.max(1, Math.round(ms / 86_400_000) + 1)
})
/** 人员成本口径提示：把折算还原成「月薪合计」，让总部一眼看出基数与折算天数。 */
const laborBasis = computed(() => {
  const s = data.value?.summary
  if (!s || !rangeDays.value) return `月薪合计 ÷ ${COST_DAYS_PER_MONTH} 天/月`
  const monthly = (s.laborCost / rangeDays.value) * COST_DAYS_PER_MONTH
  return `月薪合计 ${money(monthly)} ÷ ${COST_DAYS_PER_MONTH} 天/月`
})
const trendOpt = computed(() => costTrendOption(data.value?.trend ?? []))

/**
 * 环比：同筛选条件再取「上一等长周期」。
 * 成本率是百分数，环比用「百分点差（pp）」而不是百分比变化：35.2% → 36.4% 记 +1.2pp。
 * 成本率、食材成本、人员成本都是「越低越好」，徽标按 inverse 着色。
 */
const prevRange = computed(() => previousRange(startDate.value, endDate.value))
const { data: prevReport, isPending: prevPending } = useQuery({
  queryKey: computed(() => [
    'cost-report-prev',
    prevRange.value?.startDate ?? '',
    prevRange.value?.endDate ?? '',
    storeId.value,
  ]),
  queryFn: () =>
    reportApi.cost({
      startDate: prevRange.value!.startDate,
      endDate: prevRange.value!.endDate,
      ...(storeId.value ? { storeId: storeId.value } : {}),
    }),
  enabled: computed(() => prevRange.value !== null),
})
const prev = computed<CostReport | null>(() => prevReport.value ?? null)
const prevRangeLabel = computed(() =>
  prevRange.value ? `${prevRange.value.startDate} ~ ${prevRange.value.endDate}` : undefined,
)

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
        { 指标: '食材成本率(%)', 数值: d.summary.foodCostRate },
        { 指标: '人工成本率(%)', 数值: d.summary.laborRate },
        { 指标: '成本率(%)/FL', 数值: d.summary.costRate },
      ],
    },
    {
      name: '门店对比',
      headers: ['门店', '订单数', '净销售额', '食材成本', '人员成本', '毛利', '食材率(%)', '人工率(%)', '成本率(%)(FL)'],
      rows: d.byStore.map((s) => ({
        门店: s.storeName,
        订单数: s.orderCount,
        净销售额: s.netAmount,
        食材成本: s.goodsCost,
        人员成本: s.laborCost,
        毛利: s.grossProfit,
        '食材率(%)': s.foodCostRate,
        '人工率(%)': s.laborRate,
        '成本率(%)(FL)': s.costRate,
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
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <span v-if="data" class="text-xs text-muted-foreground">{{ data.range.startDate }} ~ {{ data.range.endDate }}</span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">净销售额</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold text-primary">{{ money(data.summary.netAmount) }}</p>
            <DeltaBadge :current="data.summary.netAmount" :previous="prev?.summary.netAmount" :previous-text="prev ? money(prev.summary.netAmount) : undefined" :range="prevRangeLabel" :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">食材成本</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ money(data.summary.goodsCost) }}</p>
            <DeltaBadge :current="data.summary.goodsCost" :previous="prev?.summary.goodsCost" :previous-text="prev ? money(prev.summary.goodsCost) : undefined" :range="prevRangeLabel" inverse :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">人员成本</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ money(data.summary.laborCost) }}</p>
            <DeltaBadge :current="data.summary.laborCost" :previous="prev?.summary.laborCost" :previous-text="prev ? money(prev.summary.laborCost) : undefined" :range="prevRangeLabel" inverse :pending="prevPending" />
            <p class="mt-1 text-xs text-muted-foreground">{{ laborBasis }}，按查询天数折算</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">毛利</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ money(data.summary.grossProfit) }}</p>
            <DeltaBadge :current="data.summary.grossProfit" :previous="prev?.summary.grossProfit" :previous-text="prev ? money(prev.summary.grossProfit) : undefined" :range="prevRangeLabel" :pending="prevPending" />
          </CardContent>
        </Card>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">食材成本率 <span class="font-normal">（原价率）</span></CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ curHasSales ? pct(data.summary.foodCostRate) : '—' }}</p>
            <DeltaBadge :current="data.summary.foodCostRate" :previous="curHasSales && prevHasSales ? prev?.summary.foodCostRate : undefined" :previous-text="prevHasSales ? pct(prev!.summary.foodCostRate) : undefined" :range="prevRangeLabel" unit="pp" inverse :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">人工成本率 <span class="font-normal">（人件费率）</span></CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ curHasSales ? pct(data.summary.laborRate) : '—' }}</p>
            <DeltaBadge :current="data.summary.laborRate" :previous="curHasSales && prevHasSales ? prev?.summary.laborRate : undefined" :previous-text="prevHasSales ? pct(prev!.summary.laborRate) : undefined" :range="prevRangeLabel" unit="pp" inverse :pending="prevPending" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">成本率 <span class="font-normal">（FL 比率）</span></CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold">{{ curHasSales ? pct(data.summary.costRate) : '—' }}</p>
            <DeltaBadge :current="data.summary.costRate" :previous="curHasSales && prevHasSales ? prev?.summary.costRate : undefined" :previous-text="prevHasSales ? pct(prev!.summary.costRate) : undefined" :range="prevRangeLabel" unit="pp" inverse :pending="prevPending" />
          </CardContent>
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
                <TableHead class="text-right">食材率</TableHead>
                <TableHead class="text-right">人工率</TableHead>
                <TableHead class="text-right">成本率(FL)</TableHead>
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
                <TableCell class="text-right">{{ showRate(s.netAmount, s.foodCostRate) }}</TableCell>
                <TableCell class="text-right">{{ showRate(s.netAmount, s.laborRate) }}</TableCell>
                <TableCell class="text-right">{{ showRate(s.netAmount, s.costRate) }}</TableCell>
              </TableRow>
              <TableRow v-if="data.byStore.length === 0">
                <TableCell colspan="9" class="text-center text-muted-foreground">该时段暂无数据</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <p class="text-xs text-muted-foreground">
        数据来源：食材成本取自库存 SALE/RETURN 流水（由收款与退菜业务事件写入），人员成本取自在职员工月薪 ÷ {{ COST_DAYS_PER_MONTH }} × 区间天数；本页不直接连接任何店内操作端。
      </p>
    </template>
  </section>
</template>
