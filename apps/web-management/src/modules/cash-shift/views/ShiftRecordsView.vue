<script setup lang="ts">
/**
 * 交班记录（资金管理 · 只读）：门店 + 时间区间查班次交班单。
 * 展示渠道汇总（含找零）、应收现金、备用金、实收现金与长短款（正数长款/负数短款，如实展示不互抵）。
 * 交班在门店收银台发起（桌面端），财务与管理端在此核对，不提供写入口。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import {
  CASH_SHIFT_CHANNEL_LABELS,
  type CashShiftChannelSummary,
  type CashShiftReport,
} from '@restaurant/shared'
import { useStoreContext } from '@/modules/store/store-context'
import { cashShiftApi } from '../api/cash-shift.api'

/**
 * 当前门店（全局门店上下文）：交班记录按单店查询，requireStore 在上下文为「全部门店」时
 * 自动落到范围内第一家并同步顶栏；在顶栏或本页切店，其他运营页一并跟随。
 */
const { storeList, isCrossStore, storeId } = useStoreContext({ requireStore: true })

function toDateInput(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
const fromDate = ref(toDateInput(new Date(Date.now() - 7 * 86_400_000)))
const toDate = ref(toDateInput(new Date()))

const query = computed(() => ({
  storeId: storeId.value,
  from: fromDate.value ? new Date(`${fromDate.value}T00:00:00`).toISOString() : undefined,
  to: toDate.value ? new Date(`${toDate.value}T23:59:59`).toISOString() : undefined,
}))

const { data, isPending, isError, error, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['cash-shifts', query.value]),
  queryFn: () => cashShiftApi.list(query.value),
  enabled: computed(() => Boolean(storeId.value)),
})
const rows = computed<CashShiftReport[]>(() => data.value ?? [])

function money(value: number): string {
  return `¥${value.toFixed(2)}`
}
function diffText(value: number): string {
  if (value === 0) return '平'
  return value > 0 ? `长款 ${money(value)}` : `短款 ${money(Math.abs(value))}`
}
function diffClass(value: number): string {
  if (value === 0) return 'text-muted-foreground'
  return value > 0 ? 'text-amber-600' : 'text-destructive'
}
function activeChannels(row: CashShiftReport): CashShiftChannelSummary[] {
  return row.channelSummary.filter((c) => c.count > 0 || c.amount !== 0 || c.changeAmount !== 0)
}
function formatTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('zh-CN', { hour12: false })
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">交班记录</h2>
      <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
        交班由门店收银台发起，渠道汇总与长短款由服务端按收款审计聚合计算；长短款 = 实收现金 − 备用金 − 应收现金，长款短款如实展示、不以长补短。本页只读。
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">结束日期从</span>
        <input v-model="fromDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      </label>
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">至</span>
        <input v-model="toDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      </label>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <p v-if="!storeId" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      请先选择门店
    </p>
    <p v-else-if="isPending" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      加载中…
    </p>
    <div v-else-if="isError" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-destructive">
      读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
      <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
    </div>
    <p v-else-if="rows.length === 0" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      该时间段暂无交班记录
    </p>

    <div v-else class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">班次时间</th>
            <th class="px-3 py-2 font-medium">收银员</th>
            <th class="px-3 py-2 font-medium">渠道汇总</th>
            <th class="px-3 py-2 text-right font-medium">应收现金</th>
            <th class="px-3 py-2 text-right font-medium">备用金</th>
            <th class="px-3 py-2 text-right font-medium">实收现金</th>
            <th class="px-3 py-2 text-right font-medium">长短款</th>
            <th class="px-3 py-2 font-medium">备注</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" class="border-b align-top last:border-b-0">
            <td class="px-3 py-2 text-xs">
              <div>{{ formatTime(row.startedAt) }}</div>
              <div class="text-muted-foreground">至 {{ formatTime(row.endedAt) }}</div>
            </td>
            <td class="px-3 py-2">{{ row.cashierName }}</td>
            <td class="px-3 py-2">
              <div v-if="activeChannels(row).length === 0" class="text-xs text-muted-foreground">无收款</div>
              <div v-else class="flex flex-wrap gap-1">
                <span
                  v-for="c in activeChannels(row)"
                  :key="c.channel"
                  class="inline-flex rounded border px-1.5 py-0.5 text-xs"
                >
                  {{ CASH_SHIFT_CHANNEL_LABELS[c.channel] }} {{ c.count }} 笔 · {{ money(c.amount) }}
                  <span v-if="c.changeAmount > 0" class="ml-1 text-muted-foreground">找零 {{ money(c.changeAmount) }}</span>
                </span>
              </div>
            </td>
            <td class="px-3 py-2 text-right tabular-nums">{{ money(row.cashExpected) }}</td>
            <td class="px-3 py-2 text-right tabular-nums">{{ money(row.cashFloat) }}</td>
            <td class="px-3 py-2 text-right tabular-nums">{{ money(row.cashCounted) }}</td>
            <td class="px-3 py-2 text-right tabular-nums" :class="diffClass(row.cashDiff)">
              {{ diffText(row.cashDiff) }}
            </td>
            <td class="px-3 py-2 text-xs text-muted-foreground">{{ row.remark ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
