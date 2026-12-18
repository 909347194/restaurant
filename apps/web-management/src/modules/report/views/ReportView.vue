<script setup lang="ts">
/**
 * 经营报表：财务跨店只读，按时间/门店汇总营收与商品排行。
 * 读订单快照，商品改名不影响历史报表。设计见 docs/design/2026-12-19-财务跨店报表设计.md。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { REVENUE_SCOPE_NOTE, type SalesReport } from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import { reportApi } from '../api/report.api'

const DAY_MS = 86_400_000
/** 与后端同口径：按北京自然日取日期，避免浏览器时区影响默认区间。 */
function isoDate(d: Date): string {
  const bj = new Date(d.getTime() + 8 * 3_600_000)
  return `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')}`
}
const today = new Date()
const startDate = ref(isoDate(new Date(today.getTime() - 29 * DAY_MS)))
const endDate = ref(isoDate(today))
const storeId = ref<string>('')

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])

const { data: report, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['sales-report', startDate.value, endDate.value, storeId.value]),
  queryFn: () => reportApi.sales({
    startDate: startDate.value,
    endDate: endDate.value,
    ...(storeId.value ? { storeId: storeId.value } : {}),
  }),
})
const data = computed<SalesReport | null>(() => report.value ?? null)
const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">经营报表</h2>
        <p class="text-xs text-muted-foreground">{{ REVENUE_SCOPE_NOTE }} · 商品名与单位取下单快照，不随改名变化。</p>
      </div>
      <button class="h-9 rounded-md border px-3 text-sm" :disabled="isFetching" @click="refetch()">
        {{ isFetching ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <label class="text-muted-foreground">开始</label>
      <input v-model="startDate" type="date" class="h-9 rounded-md border bg-background px-2" />
      <label class="text-muted-foreground">结束</label>
      <input v-model="endDate" type="date" class="h-9 rounded-md border bg-background px-2" />
      <select v-model="storeId" class="h-9 rounded-md border bg-background px-2">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <span v-if="data" class="text-xs text-muted-foreground">{{ data.range.startDate }} ~ {{ data.range.endDate }}</span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="grid gap-3 md:grid-cols-3">
        <div class="rounded-lg border bg-card p-4">
          <p class="text-xs text-muted-foreground">已收款订单</p>
          <p class="mt-1 text-2xl font-semibold">{{ num(data.summary.orderCount) }}</p>
        </div>
        <div class="rounded-lg border bg-card p-4">
          <p class="text-xs text-muted-foreground">营收合计</p>
          <p class="mt-1 text-2xl font-semibold">{{ money(data.summary.totalAmount) }}</p>
        </div>
        <div class="rounded-lg border bg-card p-4">
          <p class="text-xs text-muted-foreground">客单价</p>
          <p class="mt-1 text-2xl font-semibold">{{ money(data.summary.averageOrderAmount) }}</p>
        </div>
      </div>

      <div class="overflow-hidden rounded-lg border bg-card">
        <h3 class="border-b px-3 py-2 text-sm font-medium">门店对比</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th class="px-3 py-2 font-medium">门店</th>
                <th class="px-3 py-2 font-medium">订单数</th>
                <th class="px-3 py-2 font-medium">营收</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="data.byStore.length === 0">
                <td colspan="3" class="px-3 py-8 text-center text-muted-foreground">该时段暂无数据</td>
              </tr>
              <tr v-for="s in data.byStore" :key="s.storeId" class="border-b last:border-b-0">
                <td class="px-3 py-2">{{ s.storeName }}</td>
                <td class="px-3 py-2">{{ num(s.orderCount) }}</td>
                <td class="px-3 py-2 font-medium">{{ money(s.totalAmount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="overflow-hidden rounded-lg border bg-card">
        <h3 class="border-b px-3 py-2 text-sm font-medium">商品排行 <span class="text-xs text-muted-foreground">按销售额前 20</span></h3>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th class="px-3 py-2 font-medium">商品（下单快照）</th>
                <th class="px-3 py-2 font-medium">计件</th>
                <th class="px-3 py-2 font-medium">称重</th>
                <th class="px-3 py-2 font-medium">销售额</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="data.byGoods.length === 0">
                <td colspan="4" class="px-3 py-8 text-center text-muted-foreground">该时段暂无数据</td>
              </tr>
              <tr v-for="g in data.byGoods" :key="`${g.goodsName}-${g.unit}`" class="border-b last:border-b-0">
                <td class="px-3 py-2">{{ g.goodsName }}</td>
                <td class="px-3 py-2">{{ g.quantity > 0 ? `${num(g.quantity)} ${g.unit}` : '—' }}</td>
                <td class="px-3 py-2">{{ g.weight > 0 ? `${g.weight} ${g.unit}` : '—' }}</td>
                <td class="px-3 py-2 font-medium">{{ money(g.lineAmount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>
