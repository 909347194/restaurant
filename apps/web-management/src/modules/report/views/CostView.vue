<script setup lang="ts">
/**
 * 成本分析：店外管理端只读。
 * 食材成本来自 API 内收款/退菜业务事件写入的库存流水，人员成本来自在职员工月薪；
 * 五个操作面之间不直连，本页只消费 API 聚合结果，不在前端拼成本。
 */
import { computed, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { COST_DAYS_PER_MONTH, COST_SCOPE_NOTE, EXPENSE_SCOPE_NOTE, type CostReport } from '@restaurant/shared'
import { Button, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import EChart from '@/shared/charts/EChart.vue'
import { costTrendOption } from '@/shared/charts/options'
import { exportExcel } from '@/shared/utils/export-excel'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { reportApi } from '../api/report.api'
import DeltaBadge from '../components/DeltaBadge.vue'
import { previousRange } from '@/shared/utils/kpi-delta'

const route = useRoute()
const dateQuery = (k: string) => {
  const v = route.query[k]
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
}
/** 支持从经营总览下钻：?storeId=&startDate=&endDate= 锁定该店与同区间；缺省近 30 天、全部门店 */
const startDate = ref(dateQuery('startDate') || lastNDaysISO(30))
const endDate = ref(dateQuery('endDate') || todayISO())
const storeId = ref(typeof route.query.storeId === 'string' ? route.query.storeId : '')
/** 损益表「期间费用」行 / 门店表的费用金额 → 费用录入页（同店同区间） */
const pnlExpenseAmount = computed(() => data.value?.summary.expenseAmount ?? 0)
const expenseDrillLink = computed(() =>
  storeId.value
    ? expenseLink(storeId.value)
    : { name: 'finance-expenses', query: { startDate: startDate.value, endDate: endDate.value } },
)
/** 期间费用下钻到录入页（同店同区间） */
const expenseLink = (id: string) => ({ name: 'finance-expenses', query: { storeId: id, startDate: startDate.value, endDate: endDate.value } })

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
/**
 * 损耗率只有在「本期核对过盘点单」时才有意义：没有盘点流水（countAdjustCount = 0）说明没盘过，
 * 不是「零损耗」—— 餐饮的损耗大头恰恰来自没盘的账实差异，这里要显示「未盘点」而不是 0.00%。
 */
const wasteText = (row: { countAdjustCount: number; netAmount: number; wasteRate: number }) =>
  row.countAdjustCount === 0 ? '未盘点' : showRate(row.netAmount, row.wasteRate)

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
 * 核算口径切换：不选门店 = 总部合并（全部门店相加），选门店 = 该店独立核算。
 * 单店核算直接读 byStore 里那一行（收入侧 total/refund/discount 与人数都在行内），
 * 所以「这家的损益」不依赖 summary，也不会把别家店的成本摊进来。
 */
const selectedStore = computed(() => {
  const id = storeId.value
  if (!id) return null
  return data.value?.byStore.find((r) => r.storeId === id) ?? null
})
const pnl = computed(() => selectedStore.value ?? data.value?.summary ?? null)
const pnlScope = computed(() =>
  selectedStore.value ? `${selectedStore.value.storeName} · 单店独立核算` : '全部门店 · 合并口径',
)
/** 损益表止于贡献毛利：房租、水电、折旧等期间费用尚未接入，不能自称净利润。 */
const pnlRows = computed(() => {
  const p = pnl.value
  if (!p) return []
  return [
    { label: '营业额（已收款订单）', value: money(p.totalAmount), kind: 'in' as const },
    { label: '退款 / 退菜', value: `- ${money(p.refundAmount)}`, kind: 'minus' as const },
    { label: '折扣', value: `- ${money(p.discountAmount)}`, kind: 'minus' as const },
    { label: '净收入', value: money(p.netAmount), kind: 'subtotal' as const },
    { label: '食材成本（实际耗用）', value: `- ${money(p.goodsCost)}`, kind: 'minus' as const },
    { label: '其中：销售耗用', value: `- ${money(p.salesCost)}`, kind: 'sub' as const },
    {
      label: '其中：盘盈亏（损耗）',
      // 盘亏（正）记成本，盘盈（负）冲减成本，符号要能看出来
      value: p.wasteCost >= 0 ? `- ${money(p.wasteCost)}` : `+ ${money(-p.wasteCost)}`,
      kind: 'sub' as const,
    },
    { label: '人工成本', value: `- ${money(p.laborCost)}`, kind: 'minus' as const },
    { label: '贡献毛利', value: money(p.grossProfit), kind: 'subtotal' as const },
    { label: '期间费用（直接归属门店）', value: `- ${money(p.expenseAmount)}`, kind: 'minus' as const, drill: 'expense' as const },
    { label: '门店净利润', value: money(p.netProfit), kind: 'total' as const },
  ]
})

/**
 * 食材成本与库存对账：期初库存 + 采购入库 − 期末库存 = 实际耗用（= 销售耗用 + 盘盈亏）。
 * 差异超过 ±0.05 元才提示：移动加权平均的单价保留 4 位小数，逐笔舍入会留分位差。
 */
const inventoryRecon = computed(() => {
  const p = data.value?.summary
  if (!p) return null
  const computed = Math.round((p.openingInventory + p.purchaseAmount - p.closingInventory) * 100) / 100
  const diff = Math.round((computed - p.goodsCost) * 100) / 100
  return {
    computed,
    diff,
    balanced: Math.abs(diff) <= 0.05,
    dailyUse: rangeDays.value > 0 ? p.goodsCost / rangeDays.value : 0,
  }
})
const pnlMetrics = computed(() => {
  const p = pnl.value
  if (!p) return []
  return [
    {
      label: '净利率（净利润 ÷ 净收入）',
      value: p.netAmount > 0 ? pct(p.netProfitRate) : '—',
    },
    {
      label: '贡献毛利率',
      value: p.netAmount > 0 ? pct((p.grossProfit / p.netAmount) * 100) : '—',
    },
    // 只算门店在职（总部职能岗不挂门店，不摊进门店人效），避免与员工总数混淆
    { label: '门店在职人数', value: `${p.staffCount} 人` },
    {
      label: `人均产出（净收入/人）`,
      value: p.staffCount > 0 ? money(p.netAmount / p.staffCount) : '—',
    },
    { label: '客单价', value: p.orderCount > 0 ? money(p.totalAmount / p.orderCount) : '—' },
  ]
})
/** 合并口径下的门店排名：按净利率（净利润 ÷ 净销售额，扣完期间费用），看哪家店真赚钱（不看规模）。 */
const storeRanking = computed(() => {
  const rows = data.value?.byStore ?? []
  const rate = (r: { netAmount: number; netProfitRate: number }) =>
    r.netAmount > 0 ? r.netProfitRate : -Infinity
  return [...rows].sort((a, b) => rate(b) - rate(a))
})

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
        { 指标: '食材成本（实际耗用）', 数值: d.summary.goodsCost },
        { 指标: '　其中：销售耗用', 数值: d.summary.salesCost },
        { 指标: '　其中：盘盈亏（损耗）', 数值: d.summary.wasteCost },
        { 指标: '损耗率(%)', 数值: d.summary.countAdjustCount === 0 ? '未盘点（本期无盘点差异流水）' : d.summary.wasteRate },
        { 指标: '期初库存金额', 数值: d.summary.openingInventory },
        { 指标: '采购入库金额', 数值: d.summary.purchaseAmount },
        { 指标: '期末库存金额', 数值: d.summary.closingInventory },
        { 指标: '库存周转天数', 数值: d.summary.inventoryTurnoverDays },
        { 指标: '人员成本', 数值: d.summary.laborCost },
        { 指标: '贡献毛利', 数值: d.summary.grossProfit },
        { 指标: '期间费用（直接归属门店）', 数值: d.summary.expenseAmount },
        { 指标: '门店净利润', 数值: d.summary.netProfit },
        { 指标: '净利率(%)', 数值: d.summary.netProfitRate },
        { 指标: '食材成本率(%)', 数值: d.summary.foodCostRate },
        { 指标: '人工成本率(%)', 数值: d.summary.laborRate },
        { 指标: '成本率(%)/FL', 数值: d.summary.costRate },
      ],
    },
    {
      name: '损益表',
      headers: ['项目', '金额'],
      rows: [
        { 项目: `口径：${pnlScope.value}`, 金额: `${d.range.startDate} ~ ${d.range.endDate}` },
        ...pnlRows.value.map((r) => ({ 项目: r.label, 金额: r.value })),
        ...pnlMetrics.value.map((m) => ({ 项目: m.label, 金额: m.value })),
        { 项目: '说明', 金额: '净利润 = 贡献毛利 − 期间费用；期间费用直接归属门店（房租/水电燃气/折旧/平台抽佣/营销推广/其他），不进食材成本与库存口径' },
      ],
    },
    {
      name: '门店对比',
      headers: ['门店', '订单数', '净销售额', '食材成本', '销售耗用', '盘盈亏', '损耗率(%)', '期末库存', '周转(天)', '人员成本', '贡献毛利', '期间费用', '净利润', '净利率(%)', '人数', '人均产出', '食材率(%)', '人工率(%)', '成本率(%)(FL)'],
      rows: d.byStore.map((s) => ({
        门店: s.storeName,
        订单数: s.orderCount,
        净销售额: s.netAmount,
        食材成本: s.goodsCost,
        销售耗用: s.salesCost,
        盘盈亏: s.wasteCost,
        '损耗率(%)': s.countAdjustCount === 0 ? '未盘点' : s.wasteRate,
        期末库存: s.closingInventory,
        '周转(天)': s.inventoryTurnoverDays,
        人员成本: s.laborCost,
        贡献毛利: s.grossProfit,
        期间费用: s.expenseAmount,
        净利润: s.netProfit,
        '净利率(%)': s.netProfitRate,
        人数: s.staffCount,
        人均产出: s.staffCount > 0 ? Math.round((s.netAmount / s.staffCount) * 100) / 100 : 0,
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
          <span class="font-medium text-foreground">
            当前：{{ pnlScope }}<template v-if="isCrossStore">；不选门店看全部门店合并，选门店切换成该店独立核算。</template>
          </span>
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
          <CardHeader class="pb-1"><CardTitle class="text-xs font-normal text-muted-foreground">门店净利润（扣期间费用）</CardTitle></CardHeader>
          <CardContent>
            <p class="text-2xl font-semibold" :class="data.summary.netProfit < 0 ? 'text-destructive' : ''">{{ money(data.summary.netProfit) }}</p>
            <DeltaBadge :current="data.summary.netProfit" :previous="prev?.summary.netProfit" :previous-text="prev ? money(prev.summary.netProfit) : undefined" :range="prevRangeLabel" :pending="prevPending" />
            <p class="mt-1 text-xs text-muted-foreground">贡献毛利 {{ money(data.summary.grossProfit) }} − 期间费用 {{ money(data.summary.expenseAmount) }} · 净利率 {{ curHasSales ? pct(data.summary.netProfitRate) : '—' }}</p>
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

      <div class="grid gap-3 xl:grid-cols-3">
        <Card class="xl:col-span-2">
          <CardHeader class="pb-2">
            <CardTitle class="text-sm">
              门店损益表 <span class="text-xs font-normal text-muted-foreground">{{ pnlScope }}</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div class="divide-y text-sm">
              <div v-for="row in pnlRows" :key="row.label" class="flex items-center justify-between"
                :class="[row.kind === 'total' ? 'py-2 font-semibold' : row.kind === 'subtotal' ? 'py-2 font-medium' : row.kind === 'sub' ? 'py-1 text-xs text-muted-foreground' : 'py-2']">
                <span :class="row.kind === 'minus' || row.kind === 'sub' ? 'pl-3' : ''">
                  {{ row.label }}
                  <RouterLink v-if="row.drill && pnlExpenseAmount > 0" :to="expenseDrillLink" class="ml-1 text-xs underline">
                    看明细
                  </RouterLink>
                </span>
                <span class="tabular-nums">{{ row.value }}</span>
              </div>
            </div>
            <p class="mt-2 text-xs text-muted-foreground">{{ EXPENSE_SCOPE_NOTE }}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader class="pb-2"><CardTitle class="text-sm">单店人效</CardTitle></CardHeader>
          <CardContent class="space-y-3">
            <div v-for="m in pnlMetrics" :key="m.label">
              <p class="text-xs text-muted-foreground">{{ m.label }}</p>
              <p class="text-lg font-semibold tabular-nums">{{ m.value }}</p>
            </div>
            <div v-if="!storeId && storeRanking.length > 1" class="border-t pt-3">
              <p class="mb-2 text-xs text-muted-foreground">门店净利率排名（扣完期间费用，只看结构不看规模）</p>
              <ol class="space-y-1 text-sm">
                <li v-for="(s, i) in storeRanking" :key="s.storeId" class="flex items-center justify-between">
                  <span class="truncate">{{ i + 1 }}. {{ s.storeName }}</span>
                  <span class="tabular-nums">{{ showRate(s.netAmount, s.netProfitRate) }}</span>
                </li>
              </ol>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card v-if="inventoryRecon">
        <CardHeader class="pb-2">
          <CardTitle class="text-sm">
            食材成本与库存对账
            <span class="text-xs font-normal text-muted-foreground">{{ pnlScope }} · 期初 + 采购 − 期末 = 实际耗用（移动加权平均估值）</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div class="grid gap-4 lg:grid-cols-3">
            <div class="divide-y text-sm lg:col-span-2">
              <div class="flex justify-between py-1.5">
                <span>期初库存金额</span><span class="tabular-nums">{{ money(data.summary.openingInventory) }}</span>
              </div>
              <div class="flex justify-between py-1.5">
                <span class="pl-3 text-muted-foreground">＋ 采购入库金额</span><span class="tabular-nums">+ {{ money(data.summary.purchaseAmount) }}</span>
              </div>
              <div class="flex justify-between py-1.5">
                <span class="pl-3 text-muted-foreground">− 期末库存金额</span><span class="tabular-nums">− {{ money(data.summary.closingInventory) }}</span>
              </div>
              <div class="flex justify-between py-1.5 font-medium">
                <span>＝ 实际耗用</span><span class="tabular-nums">{{ money(inventoryRecon.computed) }}</span>
              </div>
              <div class="flex justify-between py-1.5 text-xs text-muted-foreground">
                <span class="pl-3">其中：销售耗用</span><span class="tabular-nums">{{ money(data.summary.salesCost) }}</span>
              </div>
              <div class="flex justify-between py-1.5 text-xs text-muted-foreground">
                <span class="pl-3">其中：盘盈亏（盘亏正 / 盘盈负）</span><span class="tabular-nums">{{ money(data.summary.wasteCost) }}</span>
              </div>
              <div class="flex justify-between py-1.5">
                <span>对账差异（实算 − 报表食材成本）</span>
                <span class="tabular-nums" :class="inventoryRecon.balanced ? 'text-emerald-600' : 'text-destructive'">
                  {{ inventoryRecon.balanced ? '已对平' : money(inventoryRecon.diff) }}
                </span>
              </div>
            </div>
            <div class="space-y-3">
              <div>
                <p class="text-xs text-muted-foreground">损耗率（盘盈亏 ÷ 净销售额）</p>
                <p class="text-xl font-semibold tabular-nums"
                  :class="data.summary.countAdjustCount === 0 ? 'text-muted-foreground' : ''">
                  {{ wasteText(data.summary) }}
                </p>
                <p v-if="data.summary.countAdjustCount === 0" class="text-xs text-muted-foreground">本期没有核对过的盘点单，损耗无从计算 ▼ 到「盘点核对」录入并确认后出数</p>
                <p v-else class="text-xs text-muted-foreground">依据 {{ data.summary.countAdjustCount }} 条盘点差异流水</p>
              </div>
              <div>
                <p class="text-xs text-muted-foreground">库存周转天数（期末库存 ÷ 日均耗用）</p>
                <p class="text-xl font-semibold tabular-nums">{{ data.summary.inventoryTurnoverDays > 0 ? `${data.summary.inventoryTurnoverDays.toFixed(1)} 天` : '—' }}</p>
              </div>
              <div>
                <p class="text-xs text-muted-foreground">日均食材耗用</p>
                <p class="text-xl font-semibold tabular-nums">{{ rangeDays > 0 ? money(inventoryRecon.dailyUse) : '—' }}</p>
              </div>
            </div>
          </div>
          <p class="mt-2 text-xs text-muted-foreground">
            盘盈亏来自盘点核对写入的差异流水（COUNT_ADJUST）：盘亏计入成本、盘盈冲减成本，损耗率偏高时要到盘点单里逐笔看原因；
            采购按审核入库时间计入区间。移动加权平均单价保留 4 位小数，允许 ±0.05 元舍入差。
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2">
          <CardTitle class="text-sm">
            成本趋势 <span class="text-xs font-normal text-muted-foreground">净销售额 vs 食材成本（含盘盈亏）vs 人员成本 · 按北京自然日</span>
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
                <TableHead class="text-right">贡献毛利</TableHead>
                <TableHead class="text-right">期间费用</TableHead>
                <TableHead class="text-right">净利润</TableHead>
                <TableHead class="text-right">人数</TableHead>
                <TableHead class="text-right">人均产出</TableHead>
                <TableHead class="text-right">食材率</TableHead>
                <TableHead class="text-right">人工率</TableHead>
                <TableHead class="text-right">成本率(FL)</TableHead>
                <TableHead class="text-right">损耗率</TableHead>
                <TableHead class="text-right">周转(天)</TableHead>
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
                <TableCell class="text-right">
                  <RouterLink v-if="s.expenseAmount > 0" :to="expenseLink(s.storeId)" class="hover:underline" :title="`看 ${s.storeName} 期间费用明细`">
                    {{ money(s.expenseAmount) }}
                  </RouterLink>
                  <span v-else class="text-muted-foreground">—</span>
                </TableCell>
                <TableCell class="text-right tabular-nums" :class="s.netProfit < 0 ? 'text-destructive' : ''">{{ money(s.netProfit) }}</TableCell>
                <TableCell class="text-right">{{ s.staffCount }}</TableCell>
                <TableCell class="text-right">{{ s.staffCount > 0 ? money(s.netAmount / s.staffCount) : '—' }}</TableCell>
                <TableCell class="text-right">{{ showRate(s.netAmount, s.foodCostRate) }}</TableCell>
                <TableCell class="text-right">{{ showRate(s.netAmount, s.laborRate) }}</TableCell>
                <TableCell class="text-right">{{ showRate(s.netAmount, s.costRate) }}</TableCell>
                <TableCell class="text-right">{{ wasteText(s) }}</TableCell>
                <TableCell class="text-right">{{ s.inventoryTurnoverDays > 0 ? s.inventoryTurnoverDays.toFixed(1) : '—' }}</TableCell>
              </TableRow>
              <TableRow v-if="data.byStore.length === 0">
                <TableCell colspan="15" class="text-center text-muted-foreground">该时段暂无数据</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <p class="text-xs text-muted-foreground">
        数据来源：食材成本取自库存流水（SALE/RETURN 由收款与退菜业务事件写入，COUNT_ADJUST 由盘点核对写入），人员成本取自在职员工月薪 ÷ {{ COST_DAYS_PER_MONTH }} × 区间天数，期间费用取自「财务与薪资 › 期间费用」录入（按费用归属日直接归属门店）；本页不直接连接任何店内操作端。
      </p>
    </template>
  </section>
</template>
