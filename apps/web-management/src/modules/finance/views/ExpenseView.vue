<script setup lang="ts">
/**
 * 期间费用：总部财务录入，按单据直接归属门店（不做跨店分摊）。
 * 口径见 EXPENSE_SCOPE_NOTE：期间费用不进食材成本，只在成本分析 / 经营总览里把贡献毛利扣到「门店净利润」。
 */
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_SCOPE_NOTE,
  type Expense,
  type ExpenseCategory,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import { lastNDaysISO, todayISO } from '@/shared/utils/date'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'
import { expenseApi } from '../api/expense.api'

const route = useRoute()
const queryClient = useQueryClient()
const q = (k: string) => {
  const v = route.query[k]
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
}
/** 支持从经营总览 / 成本分析下钻：?startDate=&endDate=&storeId=（缺省近 30 天、全部门店） */
const startDate = ref(q('startDate') || lastNDaysISO(30))
const endDate = ref(q('endDate') || todayISO())
const storeId = ref(typeof route.query.storeId === 'string' ? route.query.storeId : '')
const category = ref<'' | ExpenseCategory>('')

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const isCrossStore = computed(() => storeList.value.length > 1)

const { data, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['expenses', startDate.value, endDate.value, storeId.value, category.value]),
  queryFn: () =>
    expenseApi.list({
      startDate: startDate.value,
      endDate: endDate.value,
      ...(storeId.value ? { storeId: storeId.value } : {}),
      ...(category.value ? { category: category.value } : {}),
    }),
})
const money = (n: number) => `¥${n.toFixed(2)}`
const byCategoryMap = computed(() => {
  const map = new Map<ExpenseCategory, number>()
  for (const row of data.value?.byCategory ?? []) map.set(row.category, row.amount)
  return map
})

const open = ref(false)
const editing = ref<Expense | null>(null)
const form = ref({
  storeId: '',
  category: 'RENT' as ExpenseCategory,
  amount: '' as string,
  incurredOn: todayISO(),
  note: '',
})
const formError = ref('')

function openCreate() {
  editing.value = null
  form.value = {
    storeId: storeId.value || storeList.value[0]?.id || '',
    category: 'RENT',
    amount: '',
    incurredOn: todayISO(),
    note: '',
  }
  formError.value = ''
  open.value = true
}
function openEdit(row: Expense) {
  editing.value = row
  form.value = {
    storeId: row.storeId,
    category: row.category,
    amount: String(row.amount),
    incurredOn: row.incurredOn,
    note: row.note,
  }
  formError.value = ''
  open.value = true
}
async function submit() {
  formError.value = ''
  const amount = Number(form.value.amount)
  if (!form.value.storeId) {
    formError.value = '请选择归属门店（期间费用直接归属门店，不做分摊）'
    return
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    formError.value = '金额须为大于 0 的数字'
    return
  }
  try {
    const note = form.value.note.trim()
    if (editing.value) {
      await expenseApi.update(editing.value.id, {
        storeId: form.value.storeId,
        category: form.value.category,
        amount,
        incurredOn: form.value.incurredOn,
        note,
      })
    } else {
      await expenseApi.create({
        storeId: form.value.storeId,
        category: form.value.category,
        amount,
        incurredOn: form.value.incurredOn,
        ...(note ? { note } : {}),
      })
    }
    await afterChange()
    open.value = false
    toast.success(editing.value ? '费用已更新' : '费用已录入')
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存失败'
  }
}

/** 费用是净利润的组成项：录入/改动后一并失效成本分析与经营总览，避免切页看到 30s 内的旧净利润 */
async function afterChange(): Promise<void> {
  await Promise.all([
    refetch(),
    queryClient.invalidateQueries({ queryKey: ['cost-report'] }),
    queryClient.invalidateQueries({ queryKey: ['overview-report'] }),
  ])
}

const confirmOpen = ref(false)
const pendingDelete = ref<Expense | null>(null)
function askRemove(row: Expense) {
  pendingDelete.value = row
  confirmOpen.value = true
}
async function onConfirmRemove() {
  const target = pendingDelete.value
  confirmOpen.value = false
  pendingDelete.value = null
  if (!target) return
  try {
    await expenseApi.remove(target.id)
    await afterChange()
    toast.success('费用已删除')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '删除失败')
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">期间费用</h2>
        <p class="text-xs text-muted-foreground">{{ EXPENSE_SCOPE_NOTE }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-2 whitespace-nowrap">
        <button class="h-9 rounded-md border px-3 text-sm" :disabled="isFetching" @click="refetch()">
          {{ isFetching ? '刷新中…' : '刷新' }}
        </button>
        <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate()">
          录入费用
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <label class="text-muted-foreground">归属日</label>
      <input v-model="startDate" type="date" class="h-9 rounded-md border bg-background px-2" aria-label="开始日期" />
      <span class="text-muted-foreground">~</span>
      <input v-model="endDate" type="date" class="h-9 rounded-md border bg-background px-2" aria-label="结束日期" />
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="category" class="h-9 rounded-md border bg-background px-2" aria-label="分类筛选">
        <option value="">全部分类</option>
        <option v-for="c in EXPENSE_CATEGORIES" :key="c" :value="c">{{ EXPENSE_CATEGORY_LABELS[c] }}</option>
      </select>
      <span v-if="data" class="text-xs text-muted-foreground">{{ data.range.startDate }} ~ {{ data.range.endDate }}</span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">期间费用合计</p>
          <p class="text-2xl font-semibold tabular-nums">{{ money(data.total) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">共 {{ data.items.length }} 笔</p>
        </div>
        <div v-for="c in EXPENSE_CATEGORIES.slice(0, 3)" :key="c" class="rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">{{ EXPENSE_CATEGORY_LABELS[c] }}</p>
          <p class="text-2xl font-semibold tabular-nums">{{ money(byCategoryMap.get(c) ?? 0) }}</p>
        </div>
      </div>
      <div class="flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span v-for="c in EXPENSE_CATEGORIES" :key="c" class="rounded border px-2 py-1">
          {{ EXPENSE_CATEGORY_LABELS[c] }}：{{ money(byCategoryMap.get(c) ?? 0) }}
        </span>
      </div>

      <div class="overflow-x-auto rounded-lg border bg-card">
        <table class="w-full text-sm">
          <thead class="border-b text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 text-left font-medium">归属日</th>
              <th class="px-3 py-2 text-left font-medium">门店</th>
              <th class="px-3 py-2 text-left font-medium">分类</th>
              <th class="px-3 py-2 text-right font-medium">金额</th>
              <th class="px-3 py-2 text-left font-medium">备注</th>
              <th class="px-3 py-2 text-left font-medium">录入人</th>
              <th class="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            <tr v-for="row in data.items" :key="row.id">
              <td class="px-3 py-2 tabular-nums">{{ row.incurredOn }}</td>
              <td class="px-3 py-2">{{ row.storeName }}</td>
              <td class="px-3 py-2">{{ EXPENSE_CATEGORY_LABELS[row.category] }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ money(row.amount) }}</td>
              <td class="px-3 py-2 text-muted-foreground">{{ row.note || '—' }}</td>
              <td class="px-3 py-2 text-muted-foreground">{{ row.createdByName || '—' }}</td>
              <td class="px-3 py-2 text-right">
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openEdit(row)">编辑</button>
                <button class="ml-1 rounded border px-2 py-1 text-xs text-destructive hover:bg-muted" @click="askRemove(row)">删除</button>
              </td>
            </tr>
            <tr v-if="data.items.length === 0">
              <td colspan="7" class="px-3 py-10 text-center text-muted-foreground">该时段暂无期间费用，点右上角「录入费用」登记房租、水电等</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="text-xs text-muted-foreground">
        期间费用只影响「门店净利润」（= 贡献毛利 − 期间费用），不进入食材成本率 / 库存口径；按费用归属日入账，与录入时间无关。
      </p>
    </template>

    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editing ? '编辑期间费用' : '录入期间费用' }}</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1">
            <span>归属门店 *（直接归属，不分摊）</span>
            <select v-model="form.storeId" class="h-9 rounded-md border px-2" aria-label="归属门店">
              <option value="" disabled>请选择门店</option>
              <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span>费用分类 *</span>
              <select v-model="form.category" class="h-9 rounded-md border px-2" aria-label="费用分类">
                <option v-for="c in EXPENSE_CATEGORIES" :key="c" :value="c">{{ EXPENSE_CATEGORY_LABELS[c] }}</option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span>金额（元）*</span>
              <input v-model="form.amount" type="number" step="0.01" min="0" class="h-9 rounded-md border px-3" aria-label="金额" />
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span>费用归属日 *（按此日落入报表区间）</span>
            <input v-model="form.incurredOn" type="date" class="h-9 rounded-md border px-3" aria-label="费用归属日" />
          </label>
          <label class="flex flex-col gap-1">
            <span>备注（可选）</span>
            <input v-model="form.note" maxlength="200" class="h-9 rounded-md border px-3" aria-label="备注" />
          </label>
          <p v-if="formError" class="text-xs text-destructive">{{ formError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="open = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">保存</button>
        </div>
      </form>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      title="删除期间费用"
      :description="pendingDelete ? `确认删除 ${pendingDelete.incurredOn} ${pendingDelete.storeName} 的「${EXPENSE_CATEGORY_LABELS[pendingDelete.category]}」${money(pendingDelete.amount)}？删除后门店净利润会随之变化。` : ''"
      confirm-text="确认删除"
      danger
      @confirm="onConfirmRemove"
    />
  </section>
</template>