<script setup lang="ts">
/**
 * 经营总览：总部视角「门店 × 指标」一表看全 + 月度目标达成 + 异常提示。
 * 数字全部复用成本分析同一口径（净销售额 / 食材成本 / 人员成本 / 期间费用 / 净利润）；
 * 目标只用于对比展示（达成率、是否达标），不改变任何财务数字。
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { TARGET_SCOPE_NOTE, type OverviewDailyTrend, type OverviewReport } from '@restaurant/shared'
import { exportExcel } from '@/shared/utils/export-excel'
import { todayISO } from '@/shared/utils/date'
import { reportApi } from '../api/report.api'
import { targetApi } from '../api/target.api'

const month = ref(todayISO().slice(0, 7))

const { data, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['overview-report', month.value]),
  queryFn: () => reportApi.overview({ month: month.value }),
})
const report = computed<OverviewReport | null>(() => data.value ?? null)

/** 门店日趋势：近 7/14/30 天（独立查询，不阻塞月度总览） */
const trendDays = ref<7 | 14 | 30>(7)
const {
  data: trendData,
  isPending: trendPending,
  isError: trendError,
  isFetching: trendFetching,
  refetch: refetchTrend,
} = useQuery({
  queryKey: computed(() => ['overview-daily-trend', trendDays.value]),
  queryFn: () => reportApi.overviewDailyTrend({ days: trendDays.value }),
})
const trend = computed<OverviewDailyTrend | null>(() => trendData.value ?? null)
const compactMoney = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : n.toFixed(0))
const shortDate = (d: string) => d.slice(5)
/** 某店期间日均（含无营业日）；当日营业额 >0 且低于日均 50% 时黄底提示 */
const storeDailyAvg = (s: OverviewDailyTrend['stores'][number]) =>
  s.totalAmount / (trend.value?.dates.length || 1)
const isLowDay = (amount: number, avg: number) => amount > 0 && avg > 0 && amount < avg * 0.5
const trendTotal = computed(() =>
  trend.value ? trend.value.dailyTotals.reduce((sum, c) => sum + c.amount, 0) : 0,
)
const money = (n: number) => `¥${n.toFixed(2)}`
const pct1 = (n: number) => `${n.toFixed(1)}%`
const pct2 = (n: number) => `${n.toFixed(2)}%`
/** 达成率：目标为 0 或未设目标 → 「—」 */
const ach = (v: number | null) => (v === null ? '—' : pct1(v))
/** 达成率徽标：营收/净利「越高越好」；进行中月份对比时间进度给色。 */
const achClass = (v: number | null, progress: number) => {
  if (v === null) return 'text-muted-foreground'
  if (progress >= 100) return v >= 100 ? 'text-emerald-600' : 'text-destructive'
  if (progress <= 0) return ''
  return v + 1 >= progress ? 'text-emerald-600' : 'text-destructive'
}

type DrillQuery = Record<string, string>

/** 期间费用明细：按同一区间（进行中的月份到「今天」）+ 可带门店下钻到费用录入页 */
function expenseDrill(storeId?: string): { name: string; query: DrillQuery } {
  const r = report.value?.range
  const query: DrillQuery = {}
  if (r) {
    query.startDate = r.startDate
    query.endDate = r.endDate
  }
  if (storeId) query.storeId = storeId
  return { name: 'finance-expenses', query }
}
/** 成本明细：回到成本分析并锁定该店、同一区间 */
function costDrill(storeId: string): { name: string; query: DrillQuery } {
  const r = report.value?.range
  const query: DrillQuery = { storeId }
  if (r) {
    query.startDate = r.startDate
    query.endDate = r.endDate
  }
  return { name: 'report-cost', query }
}
/** 告警 → 处理入口：未盘点去核对盘点单；成本/营收类去成本分析看该店；未设目标在页内弹窗处理（null） */
function alertDrill(code: string, storeId: string) {
  if (code === 'NOT_COUNTED') return { name: 'stock-inventory-counts', query: { status: 'PENDING' } as DrillQuery }
  if (code === 'NO_TARGET') return null
  return costDrill(storeId)
}

const open = ref(false)
const editingStore = ref<{ storeId: string; storeName: string; targetId: string | null } | null>(null)
const form = ref<Record<'revenueTarget' | 'foodCostRateTarget' | 'laborRateTarget' | 'netProfitTarget', string | number>>({
  revenueTarget: '',
  foodCostRateTarget: '',
  laborRateTarget: '',
  netProfitTarget: '',
})
const formError = ref('')
const saving = ref(false)

function openTarget(row: OverviewReport['stores'][number]) {
  editingStore.value = { storeId: row.storeId, storeName: row.storeName, targetId: row.target?.id ?? null }
  form.value = {
    revenueTarget: row.target ? String(row.target.revenueTarget) : '',
    foodCostRateTarget: row.target?.foodCostRateTarget !== null && row.target?.foodCostRateTarget !== undefined ? String(row.target.foodCostRateTarget) : '',
    laborRateTarget: row.target?.laborRateTarget !== null && row.target?.laborRateTarget !== undefined ? String(row.target.laborRateTarget) : '',
    netProfitTarget: row.target?.netProfitTarget !== null && row.target?.netProfitTarget !== undefined ? String(row.target.netProfitTarget) : '',
  }
  formError.value = ''
  open.value = true
}
const numOrNull = (v: string | number): number | null | undefined => {
  const t = String(v).trim()
  if (t === '') return null
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}
const queryClient = useQueryClient()
async function submitTarget() {
  formError.value = ''
  const store = editingStore.value
  if (!store) return
  const revenueTarget = numOrNull(form.value.revenueTarget)
  if (revenueTarget === null || revenueTarget === undefined || revenueTarget < 0) {
    formError.value = '净销售额目标必填，且不得为负'
    return
  }
  const foodCostRateTarget = numOrNull(form.value.foodCostRateTarget)
  const laborRateTarget = numOrNull(form.value.laborRateTarget)
  const netProfitTarget = numOrNull(form.value.netProfitTarget)
  if (foodCostRateTarget === undefined || laborRateTarget === undefined || netProfitTarget === undefined) {
    formError.value = '目标须为数字；不考核的项留空'
    return
  }
  saving.value = true
  try {
    await targetApi.upsert({
      storeId: store.storeId,
      month: month.value,
      revenueTarget,
      foodCostRateTarget,
      laborRateTarget,
      netProfitTarget,
    })
    await queryClient.invalidateQueries({ queryKey: ['overview-report'] })
    await refetch()
    open.value = false
    toast.success(`${store.storeName} ${month.value} 目标已保存`)
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}
async function clearTarget() {
  const store = editingStore.value
  if (!store?.targetId) return
  saving.value = true
  try {
    await targetApi.remove(store.targetId)
    await queryClient.invalidateQueries({ queryKey: ['overview-report'] })
    await refetch()
    open.value = false
    toast.success('目标已清除')
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '清除失败'
  } finally {
    saving.value = false
  }
}

async function onExport() {
  const d = report.value
  if (!d) return
  const t = d.targetSummary
  await exportExcel(`经营总览_${d.month}.xlsx`, [
    {
      name: '目标汇总',
      headers: ['指标', '数值'],
      rows: [
        { 指标: '月份', 数值: d.month },
        { 指标: '本月时间进度(%)', 数值: d.monthProgressPct },
        { 指标: '已设目标门店数', 数值: t.configuredStores },
        { 指标: '净销售额', 数值: d.summary.netAmount },
        { 指标: '营收目标合计（已设目标门店）', 数值: t.revenueTarget ?? '—' },
        { 指标: '营收达成率(%)', 数值: t.revenueAchievementPct ?? '—' },
        { 指标: '食材成本', 数值: d.summary.goodsCost },
        { 指标: '人员成本', 数值: d.summary.laborCost },
        { 指标: '贡献毛利', 数值: d.summary.grossProfit },
        { 指标: '期间费用', 数值: d.summary.expenseAmount },
        { 指标: '门店净利润', 数值: d.summary.netProfit },
        { 指标: '净利率(%)', 数值: d.summary.netProfitRate },
        { 指标: '净利目标合计', 数值: t.netProfitTarget ?? '—' },
        { 指标: '净利达成率(%)', 数值: t.netProfitAchievementPct ?? '—' },
        { 指标: '食材率超标门店数', 数值: t.foodCostRateOverStores },
        { 指标: '人工率超标门店数', 数值: t.laborRateOverStores },
      ],
    },
    {
      name: '门店经营总览',
      headers: [
        '门店', '净销售额', '营收目标', '营收达成率(%)', '食材率(%)', '食材率目标(%)', '人工率(%)', '人工率目标(%)',
        '贡献毛利', '期间费用', '净利润', '净利率(%)', '净利目标', '净利达成率(%)', '损耗率(%)', '周转(天)', '提示',
      ],
      rows: d.stores.map((s) => ({
        门店: s.storeName,
        净销售额: s.netAmount,
        营收目标: s.target?.revenueTarget ?? '—',
        '营收达成率(%)': s.revenueAchievementPct ?? '—',
        '食材率(%)': s.netAmount > 0 ? s.foodCostRate : '—',
        '食材率目标(%)': s.target?.foodCostRateTarget ?? '—',
        '人工率(%)': s.netAmount > 0 ? s.laborRate : '—',
        '人工率目标(%)': s.target?.laborRateTarget ?? '—',
        贡献毛利: s.grossProfit,
        期间费用: s.expenseAmount,
        净利润: s.netProfit,
        '净利率(%)': s.netAmount > 0 ? s.netProfitRate : '—',
        净利目标: s.target?.netProfitTarget ?? '—',
        '净利达成率(%)': s.netProfitAchievementPct ?? '—',
        '损耗率(%)': s.countAdjustCount === 0 ? '未盘点' : s.wasteRate,
        '周转(天)': s.inventoryTurnoverDays,
        提示: s.alerts.map((a) => a.text).join('；') || '—',
      })),
    },
  ])
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">经营总览</h2>
        <p class="text-xs text-muted-foreground">
          总部按月看「门店 × 指标」：净销售额、食材率、人工率、贡献毛利、期间费用、净利润，以及目标达成与异常提示。{{ TARGET_SCOPE_NOTE }}
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2 whitespace-nowrap">
        <button class="h-9 rounded-md border px-3 text-sm" :disabled="isFetching" @click="refetch()">
          {{ isFetching ? '刷新中…' : '刷新' }}
        </button>
        <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="!report" @click="onExport">
          导出 Excel
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <label class="text-muted-foreground">月份</label>
      <input v-model="month" type="month" class="h-9 rounded-md border bg-background px-2" aria-label="月份" />
      <span v-if="report" class="text-xs text-muted-foreground">
        {{ report.range.startDate }} ~ {{ report.range.endDate }} · 本月时间进度 {{ report.monthProgressPct }}%
      </span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="report">
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">净销售额（全部门店）</p>
          <p class="text-2xl font-semibold text-primary tabular-nums">{{ money(report.summary.netAmount) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">
            <template v-if="report.targetSummary.revenueTarget !== null">
              营收目标 {{ money(report.targetSummary.revenueTarget) }} ·
              <span :class="achClass(report.targetSummary.revenueAchievementPct, report.monthProgressPct)">
                达成 {{ ach(report.targetSummary.revenueAchievementPct) }}
              </span>
            </template>
            <template v-else>尚未设定营收目标</template>
          </p>
        </div>
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">门店净利润（扣期间费用后）</p>
          <p class="text-2xl font-semibold tabular-nums" :class="report.summary.netProfit < 0 ? 'text-destructive' : ''">
            {{ money(report.summary.netProfit) }}
          </p>
          <p class="mt-1 text-xs text-muted-foreground">
            净利率 {{ report.summary.netAmount > 0 ? pct2(report.summary.netProfitRate) : '—' }} · 贡献毛利 {{ money(report.summary.grossProfit) }}
          </p>
        </div>
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">期间费用（直接归属门店）</p>
          <RouterLink :to="expenseDrill()" class="text-2xl font-semibold tabular-nums hover:underline">
            {{ money(report.summary.expenseAmount) }}
          </RouterLink>
          <p class="mt-1 text-xs text-muted-foreground">
            房租 / 水电 / 折旧 / 平台抽佣 / 营销 / 其他 ·
            <RouterLink :to="expenseDrill()" class="underline">看明细</RouterLink>
          </p>
        </div>
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">目标达成（已设目标 {{ report.targetSummary.configuredStores }} 家）</p>
          <p class="mt-1 text-sm">
            净利目标：
            <span v-if="report.targetSummary.netProfitTarget !== null">
              {{ money(report.targetSummary.netProfitTarget) }} ·
              <span class="font-semibold" :class="achClass(report.targetSummary.netProfitAchievementPct, report.monthProgressPct)">
                {{ ach(report.targetSummary.netProfitAchievementPct) }}
              </span>
            </span>
            <span v-else class="text-muted-foreground">未设</span>
          </p>
          <p class="mt-1 text-xs text-muted-foreground">
            食材率超标 <span :class="report.targetSummary.foodCostRateOverStores > 0 ? 'font-semibold text-destructive' : ''">{{ report.targetSummary.foodCostRateOverStores }}</span> 家 ·
            人工率超标 <span :class="report.targetSummary.laborRateOverStores > 0 ? 'font-semibold text-destructive' : ''">{{ report.targetSummary.laborRateOverStores }}</span> 家
          </p>
        </div>
      </div>

      <div class="overflow-x-auto rounded-lg border bg-card">
        <table class="w-full text-sm">
          <thead class="border-b whitespace-nowrap text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 text-left font-medium">门店</th>
              <th class="px-3 py-2 text-right font-medium">净销售额</th>
              <th class="px-3 py-2 text-right font-medium">营收目标 / 达成</th>
              <th class="px-3 py-2 text-right font-medium">食材率 / 目标</th>
              <th class="px-3 py-2 text-right font-medium">人工率 / 目标</th>
              <th class="px-3 py-2 text-right font-medium">贡献毛利</th>
              <th class="px-3 py-2 text-right font-medium">期间费用</th>
              <th class="px-3 py-2 text-right font-medium">净利润</th>
              <th class="px-3 py-2 text-right font-medium">净利目标 / 达成</th>
              <th class="px-3 py-2 text-right font-medium">损耗率</th>
              <th class="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            <template v-for="s in report.stores" :key="s.storeId">
              <tr>
                <td class="whitespace-nowrap px-3 py-2 font-medium">{{ s.storeName }}</td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">{{ money(s.netAmount) }}</td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  <template v-if="s.target">
                    <span class="text-muted-foreground">{{ money(s.target.revenueTarget) }}</span>
                    <span class="mx-1">·</span>
                    <span :class="achClass(s.revenueAchievementPct, report.monthProgressPct)">{{ ach(s.revenueAchievementPct) }}</span>
                  </template>
                  <span v-else class="text-muted-foreground">未设目标</span>
                </td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  <template v-if="s.netAmount > 0">
                    <span :class="s.foodCostRateOnTarget === false ? 'font-semibold text-destructive' : s.foodCostRateOnTarget ? 'text-emerald-600' : ''">
                      {{ pct2(s.foodCostRate) }}
                    </span>
                    <span v-if="s.target?.foodCostRateTarget !== null && s.target?.foodCostRateTarget !== undefined" class="text-xs text-muted-foreground"> / {{ s.target.foodCostRateTarget }}%</span>
                  </template>
                  <template v-else>—</template>
                </td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  <template v-if="s.netAmount > 0">
                    <span :class="s.laborRateOnTarget === false ? 'font-semibold text-destructive' : s.laborRateOnTarget ? 'text-emerald-600' : ''">
                      {{ pct2(s.laborRate) }}
                    </span>
                    <span v-if="s.target?.laborRateTarget !== null && s.target?.laborRateTarget !== undefined" class="text-xs text-muted-foreground"> / {{ s.target.laborRateTarget }}%</span>
                  </template>
                  <template v-else>—</template>
                </td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">{{ money(s.grossProfit) }}</td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  <RouterLink
                    v-if="s.expenseAmount > 0"
                    :to="expenseDrill(s.storeId)"
                    class="hover:underline"
                    :title="`看 ${s.storeName} 期间费用明细`"
                  >{{ money(s.expenseAmount) }}</RouterLink>
                  <span v-else class="text-muted-foreground">—</span>
                </td>
                <td class="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums" :class="s.netProfit < 0 ? 'text-destructive' : ''">{{ money(s.netProfit) }}</td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  <template v-if="s.target && s.target.netProfitTarget !== null">
                    <span class="text-muted-foreground">{{ money(s.target.netProfitTarget) }}</span>
                    <span class="mx-1">·</span>
                    <span :class="achClass(s.netProfitAchievementPct, report.monthProgressPct)">{{ ach(s.netProfitAchievementPct) }}</span>
                  </template>
                  <span v-else class="text-muted-foreground">—</span>
                </td>
                <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums" :class="s.countAdjustCount === 0 ? 'text-muted-foreground' : ''">
                  {{ s.countAdjustCount === 0 ? '未盘点' : pct2(s.wasteRate) }}
                </td>
                <td class="whitespace-nowrap px-3 py-2 text-right">
                  <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openTarget(s)">
                    {{ s.target ? '改目标' : '设目标' }}
                  </button>
                </td>
              </tr>
              <tr v-if="s.alerts.length > 0" class="border-0 bg-muted/30">
                <td colspan="11" class="px-3 pb-2 pt-0">
                  <div class="flex flex-wrap gap-1 pl-[calc(0.75rem)]">
                    <template v-for="a in s.alerts" :key="a.code">
                      <button
                        v-if="a.code === 'NO_TARGET'"
                        class="rounded border px-1.5 py-0.5 text-xs hover:bg-muted"
                        :class="a.severity === 'warn' ? 'border-destructive/40 text-destructive' : 'text-muted-foreground'"
                        @click="openTarget(s)"
                      >{{ a.text }} · 去设定</button>
                      <RouterLink
                        v-else
                        :to="alertDrill(a.code, s.storeId)!"
                        class="rounded border px-1.5 py-0.5 text-xs hover:bg-muted"
                        :class="a.severity === 'warn' ? 'border-destructive/40 text-destructive' : 'text-muted-foreground'"
                      >{{ a.text }}</RouterLink>
                    </template>
                  </div>
                </td>
              </tr>
            </template>
            <tr v-if="report.stores.length === 0">
              <td colspan="11" class="px-3 py-10 text-center text-muted-foreground">本月暂无可展示的门店数据</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="space-y-2 rounded-lg border bg-card p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">门店日趋势</h3>
            <p class="text-xs text-muted-foreground">
              近 {{ trend?.days ?? trendDays }} 天各店每日营业额与订单数（已收款订单口径，按北京自然日）
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button
              v-for="d in ([7, 14, 30] as const)"
              :key="d"
              class="h-8 rounded-md border px-2.5 text-xs"
              :class="trendDays === d ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'"
              @click="trendDays = d"
            >近 {{ d }} 天</button>
            <button class="h-8 rounded-md border px-2.5 text-xs" :disabled="trendFetching" @click="() => refetchTrend()">
              {{ trendFetching ? '刷新中…' : '刷新' }}
            </button>
          </div>
        </div>
        <div v-if="trendPending" class="rounded-md border px-3 py-8 text-center text-sm text-muted-foreground">加载中…</div>
        <div v-else-if="trendError" class="rounded-md border px-3 py-8 text-center text-sm text-destructive">加载失败</div>
        <template v-else-if="trend">
          <div class="overflow-x-auto">
            <table class="w-full text-xs">
              <thead class="border-b whitespace-nowrap text-muted-foreground">
                <tr>
                  <th class="sticky left-0 bg-card px-2 py-1.5 text-left font-medium">门店</th>
                  <th v-for="d in trend.dates" :key="d" class="px-2 py-1.5 text-right font-medium">{{ shortDate(d) }}</th>
                  <th class="px-2 py-1.5 text-right font-medium">合计</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                <tr v-for="s in trend.stores" :key="s.storeId">
                  <td class="sticky left-0 whitespace-nowrap bg-card px-2 py-1.5 font-medium">{{ s.storeName }}</td>
                  <td
                    v-for="c in s.cells"
                    :key="c.date"
                    class="whitespace-nowrap px-2 py-1.5 text-right tabular-nums"
                    :class="isLowDay(c.amount, storeDailyAvg(s)) ? 'bg-amber-100/70 text-amber-900' : c.amount === 0 ? 'text-muted-foreground' : ''"
                    :title="`${c.date} 营业额 ¥${c.amount.toFixed(2)} · ${c.orderCount} 单`"
                  >
                    <span>{{ compactMoney(c.amount) }}</span>
                    <span v-if="c.orderCount" class="ml-0.5 text-[10px] text-muted-foreground">{{ c.orderCount }}单</span>
                  </td>
                  <td class="whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums">{{ compactMoney(s.totalAmount) }}</td>
                </tr>
                <tr v-if="trend.stores.length === 0">
                  <td :colspan="trend.dates.length + 2" class="px-3 py-6 text-center text-muted-foreground">近 {{ trend.days }} 天暂无门店数据</td>
                </tr>
                <tr v-else class="bg-muted/30">
                  <td class="sticky left-0 whitespace-nowrap bg-muted/30 px-2 py-1.5 font-medium">全部门店合计</td>
                  <td v-for="c in trend.dailyTotals" :key="c.date" class="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">
                    {{ compactMoney(c.amount) }}
                  </td>
                  <td class="whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums">{{ compactMoney(trendTotal) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="text-[11px] text-muted-foreground">
            口径与销售报表 / 资金日报一致：已收款订单营业额（total_amount），按北京自然日归日；单元格显示「营业额 + 订单数」，
            黄底 = 当日营业额低于该店期间日均的 50%（仅提示）。
          </p>
        </template>
      </div>

      <p class="text-xs text-muted-foreground">
        口径：净利润 = 净销售额 − 食材成本 − 人员成本（贡献毛利）− 期间费用；期间费用按费用归属日直接归属门店，不做跨店分摊；
        成本率目标「实际 ≤ 目标」为达标；达成率与本月时间进度对比（进行中的月份才有意义）。无目标的门店不参与达成率统计。
      </p>
    </template>

    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitTarget">
        <h3 class="mb-1 text-base font-semibold">设定月度目标</h3>
        <p class="mb-4 text-xs text-muted-foreground">{{ editingStore?.storeName }} · {{ month }}</p>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1">
            <span>净销售额目标（元）*</span>
            <input v-model="form.revenueTarget" type="number" step="0.01" min="0" class="h-9 rounded-md border px-3" aria-label="净销售额目标" />
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span>食材率目标（%，可空）</span>
              <input v-model="form.foodCostRateTarget" type="number" step="0.01" min="0" max="100" class="h-9 rounded-md border px-3" aria-label="食材率目标" />
            </label>
            <label class="flex flex-col gap-1">
              <span>人工率目标（%，可空）</span>
              <input v-model="form.laborRateTarget" type="number" step="0.01" min="0" max="100" class="h-9 rounded-md border px-3" aria-label="人工率目标" />
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span>净利目标（元，可空；亏损预算填负数）</span>
            <input v-model="form.netProfitTarget" type="number" step="0.01" class="h-9 rounded-md border px-3" aria-label="净利目标" />
          </label>
          <p class="text-xs text-muted-foreground">不考核的项留空；设目标不改变任何财务数字，只用于达成率与超标提示。</p>
          <p v-if="formError" class="text-xs text-destructive">{{ formError }}</p>
        </div>
        <div class="mt-6 flex items-center justify-end gap-2">
          <button
            v-if="editingStore?.targetId"
            type="button"
            class="mr-auto h-9 rounded-md border px-4 text-sm text-destructive"
            :disabled="saving"
            @click="clearTarget"
          >清除目标</button>
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="open = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="saving">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>