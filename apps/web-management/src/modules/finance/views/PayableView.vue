<script setup lang="ts">
/**
 * 应付账款：采购单审核入库自动生成一条应付（金额 = 采购单合计，归属入库日与门店），
 * 总部财务在这里看「还欠供应商多少、本期付了多少现金」，并登记付款（可分次）。
 * 口径见 PAYABLE_SCOPE_NOTE：应付不重复进损益，食材成本在入库时已计入。
 */
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PAYABLE_PAYMENT_METHODS,
  PAYABLE_PAYMENT_METHOD_LABELS,
  PAYABLE_SCOPE_NOTE,
  PAYABLE_STATUS_LABELS,
  type Payable,
  type PayablePaymentMethod,
  type PayableStatus,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import { payableApi } from '../api/payable.api'

const route = useRoute()
const queryClient = useQueryClient()
const storeId = ref(typeof route.query.storeId === 'string' ? route.query.storeId : '')
const startDate = ref(lastNDaysISO(30))
const endDate = ref(todayISO())
const status = ref<'' | PayableStatus>('')
const page = ref(1)
const pageSize = 100 // 后端 pageQuerySchema 上限 100，超了会 400
watch([storeId, startDate, endDate, status], () => {
  page.value = 1
})

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const isCrossStore = computed(() => storeList.value.length > 1)

const query = computed(() => ({
  startDate: startDate.value,
  endDate: endDate.value,
  ...(storeId.value ? { storeId: storeId.value } : {}),
}))

const summary = useQuery({
  queryKey: computed(() => ['payable-summary', query.value.storeId ?? '', startDate.value, endDate.value]),
  queryFn: () => payableApi.summary({ ...query.value, page: 1, pageSize: 20 }),
})

const listQuery = useQuery({
  queryKey: computed(() => ['payables', query.value.storeId ?? '', startDate.value, endDate.value, status.value, page.value]),
  queryFn: () =>
    payableApi.list({
      ...query.value,
      page: page.value,
      pageSize,
      ...(status.value ? { status: status.value } : {}),
    }),
})

const money = (n: number) => `¥${n.toFixed(2)}`
const rows = computed(() => listQuery.data.value?.list ?? [])
const total = computed(() => listQuery.data.value?.total ?? 0)
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const openRows = computed(() => rows.value.filter((r) => r.status !== 'PAID'))
/** 区间内未付 vs 累计未付的差额：差额是区间之前遗留的欠款，提示财务把业务日往前调 */
const inRangeOpen = computed(() => openRows.value.reduce((sum, r) => sum + r.balance, 0))
const carriedOpen = computed(() =>
  Math.max(0, (summary.data.value?.openBalance ?? 0) - inRangeOpen.value),
)

const payOpen = ref(false)
const paying = ref<Payable | null>(null)
const payForm = ref({ amount: '', paidOn: todayISO(), method: 'BANK' as PayablePaymentMethod, note: '' })
const payError = ref('')

function openPay(row: Payable) {
  paying.value = row
  payForm.value = { amount: String(row.balance), paidOn: todayISO(), method: 'BANK', note: '' }
  payError.value = ''
  payOpen.value = true
}
async function submitPay() {
  payError.value = ''
  const target = paying.value
  if (!target) return
  const amount = Number(payForm.value.amount)
  if (!Number.isFinite(amount) || amount <= 0) {
    payError.value = '付款金额须为大于 0 的数字'
    return
  }
  if (amount > target.balance + 0.001) {
    payError.value = `付款金额超过未付余额 ${money(target.balance)}`
    return
  }
  try {
    await payableApi.pay(target.id, {
      amount,
      paidOn: payForm.value.paidOn,
      method: payForm.value.method,
      ...(payForm.value.note.trim() ? { note: payForm.value.note.trim() } : {}),
    })
    await Promise.all([
      listQuery.refetch(),
      summary.refetch(),
      queryClient.invalidateQueries({ queryKey: ['suppliers'] }),
    ])
    payOpen.value = false
    toast.success('付款已登记')
  } catch (err) {
    payError.value = err instanceof Error ? err.message : '登记失败'
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">应付账款</h2>
        <p class="text-xs text-muted-foreground">{{ PAYABLE_SCOPE_NOTE }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-2 whitespace-nowrap">
        <button class="h-9 rounded-md border px-3 text-sm" :disabled="listQuery.isFetching.value" @click="listQuery.refetch(); summary.refetch()">
          {{ listQuery.isFetching.value ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <label class="text-muted-foreground">业务日</label>
      <input v-model="startDate" type="date" class="h-9 rounded-md border bg-background px-2" aria-label="开始日期" />
      <span class="text-muted-foreground">~</span>
      <input v-model="endDate" type="date" class="h-9 rounded-md border bg-background px-2" aria-label="结束日期" />
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="status" class="h-9 rounded-md border bg-background px-2" aria-label="状态筛选">
        <option value="">全部状态</option>
        <option v-for="(label, key) in PAYABLE_STATUS_LABELS" :key="key" :value="key">{{ label }}</option>
      </select>
      <span v-if="summary.data.value" class="text-xs text-muted-foreground">
        {{ summary.data.value.range.startDate }} ~ {{ summary.data.value.range.endDate }}
      </span>
    </div>

    <div v-if="summary.isPending.value" class="rounded-lg border bg-card px-3 py-8 text-center text-sm text-muted-foreground">加载中…</div>
    <template v-else-if="summary.data.value">
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">本期新增应付</p>
          <p class="text-2xl font-semibold tabular-nums">{{ money(summary.data.value.incurredAmount) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">
            {{ summary.data.value.orderCount }} 张采购入库 · {{ summary.data.value.supplierCount }} 家供应商
          </p>
        </div>
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">本期已付</p>
          <p class="text-2xl font-semibold tabular-nums text-emerald-600">{{ money(summary.data.value.paidAmount) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">按付款日统计</p>
        </div>
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">未付余额（累计）</p>
          <p class="text-2xl font-semibold tabular-nums" :class="summary.data.value.openBalance > 0 ? 'text-destructive' : ''">
            {{ money(summary.data.value.openBalance) }}
          </p>
          <p class="mt-1 text-xs text-muted-foreground">
            按「应付 − 已付」算差额<span v-if="carriedOpen > 0">；其中 {{ money(carriedOpen) }} 是本期之前遗留，把业务日起点往前调可查</span>
          </p>
        </div>
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">待付款单数（累计）</p>
          <p class="text-2xl font-semibold tabular-nums">{{ summary.data.value.openCount }}</p>
          <p class="mt-1 text-xs text-muted-foreground">当前筛选范围内未付清的单据（区间内 {{ openRows.length }} 张）</p>
        </div>
      </div>

      <div v-if="summary.data.value.byStore.length > 1" class="overflow-x-auto rounded-lg border bg-card">
        <table class="w-full text-sm">
          <thead class="border-b text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 text-left font-medium">门店</th>
              <th class="px-3 py-2 text-right font-medium">本期新增应付</th>
              <th class="px-3 py-2 text-right font-medium">累计未付余额</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            <tr v-for="row in summary.data.value.byStore" :key="row.storeId">
              <td class="px-3 py-2">{{ row.storeName }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ money(row.incurredAmount) }}</td>
              <td class="px-3 py-2 text-right tabular-nums" :class="row.openBalance > 0 ? 'text-destructive' : 'text-muted-foreground'">
                {{ money(row.openBalance) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="summary.data.value.bySupplier.length > 0" class="flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span class="rounded border px-2 py-1">按供应商：</span>
        <span v-for="s in summary.data.value.bySupplier" :key="s.supplierId ?? s.supplierName" class="rounded border px-2 py-1">
          {{ s.supplierName }}：{{ money(s.incurredAmount) }}
        </span>
      </div>

      <div v-if="listQuery.isPending.value" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
      <div v-else-if="listQuery.isError.value" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
      <div v-else class="overflow-x-auto rounded-lg border bg-card">
        <table class="w-full text-sm">
          <thead class="border-b text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 text-left font-medium">业务日</th>
              <th class="px-3 py-2 text-left font-medium">门店</th>
              <th class="px-3 py-2 text-left font-medium">供应商</th>
              <th class="px-3 py-2 text-left font-medium">采购单</th>
              <th class="px-3 py-2 text-right font-medium">应付</th>
              <th class="px-3 py-2 text-right font-medium">已付</th>
              <th class="px-3 py-2 text-right font-medium">余额</th>
              <th class="px-3 py-2 text-left font-medium">状态</th>
              <th class="px-3 py-2 text-right font-medium">操作</th>
              <th class="px-3 py-2 text-left font-medium">付款记录</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            <tr v-for="row in rows" :key="row.id">
              <td class="whitespace-nowrap px-3 py-2 tabular-nums">{{ row.bizDate }}</td>
              <td class="whitespace-nowrap px-3 py-2">{{ row.storeName }}</td>
              <td class="whitespace-nowrap px-3 py-2">{{ row.supplierName }}</td>
              <td class="whitespace-nowrap px-3 py-2 text-muted-foreground">{{ row.purchaseOrderNo || '—' }}</td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">{{ money(row.amount) }}</td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums text-emerald-700">{{ money(row.paidAmount) }}</td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums" :class="row.balance > 0 ? 'font-medium text-destructive' : 'text-muted-foreground'">
                {{ money(row.balance) }}
              </td>
              <td class="whitespace-nowrap px-3 py-2">
                <span
                  class="whitespace-nowrap rounded px-2 py-0.5 text-xs"
                  :class="
                    row.status === 'PAID'
                      ? 'bg-emerald-50 text-emerald-700'
                      : row.status === 'PARTIAL'
                        ? 'bg-amber-50 text-amber-700'
                        : 'bg-red-50 text-red-700'
                  "
                >
                  {{ PAYABLE_STATUS_LABELS[row.status] }}
                </span>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right">
                <button
                  class="whitespace-nowrap rounded border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
                  :disabled="row.balance <= 0"
                  @click="openPay(row)"
                >
                  登记付款
                </button>
              </td>
              <td class="max-w-[260px] whitespace-normal break-words px-3 py-2 text-xs text-muted-foreground">
                <span v-if="row.payments.length === 0">—</span>
                <span v-else>
                  {{ row.payments.map((p) => `${p.paidOn} ${PAYABLE_PAYMENT_METHOD_LABELS[p.method as PayablePaymentMethod] ?? p.method} ${money(p.amount)}`).join('；') }}
                </span>
              </td>
            </tr>
            <tr v-if="rows.length === 0">
              <td colspan="10" class="px-3 py-10 text-center text-muted-foreground">
                该时段没有应付：采购单在「采购入库」审核入库后会自动生成应付
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="listQuery.data.value" class="flex items-center justify-end gap-2 text-xs text-muted-foreground">
        <span>共 {{ total }} 条</span>
        <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">上一页</button>
        <span>第 {{ page }} / {{ totalPages }} 页</span>
        <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page >= totalPages" @click="page += 1">下一页</button>
      </div>
    </template>

    <div v-if="payOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitPay">
        <h3 class="mb-1 text-base font-semibold">登记付款</h3>
        <p v-if="paying" class="mb-4 text-xs text-muted-foreground">
          {{ paying.storeName }} · {{ paying.supplierName }} · {{ paying.purchaseOrderNo || '无采购单号' }} ·
          应付 {{ money(paying.amount) }}，未付 {{ money(paying.balance) }}
        </p>
        <div class="flex flex-col gap-3 text-sm">
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span>付款金额（元）*</span>
              <input v-model="payForm.amount" type="number" step="0.01" min="0" class="h-9 rounded-md border px-3" aria-label="付款金额" />
            </label>
            <label class="flex flex-col gap-1">
              <span>付款日期 *</span>
              <input v-model="payForm.paidOn" type="date" class="h-9 rounded-md border px-3" aria-label="付款日期" />
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span>付款方式</span>
            <select v-model="payForm.method" class="h-9 rounded-md border px-2" aria-label="付款方式">
              <option v-for="m in PAYABLE_PAYMENT_METHODS" :key="m" :value="m">{{ PAYABLE_PAYMENT_METHOD_LABELS[m] }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span>备注（可选）</span>
            <input v-model="payForm.note" maxlength="200" class="h-9 rounded-md border px-3" aria-label="付款备注" />
          </label>
          <p v-if="payError" class="text-xs text-destructive">{{ payError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="payOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">确认登记</button>
        </div>
      </form>
    </div>
  </section>
</template>
