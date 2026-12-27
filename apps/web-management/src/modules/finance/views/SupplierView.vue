<script setup lang="ts">
/**
 * 供应商主数据：总部财务与超管维护，门店只在采购单选供应商（只读，见 PAGE_ACCESS.suppliersRead）。
 * 列表直接给「累计应付 / 未付余额」，一眼看出欠这家多少；停用不删历史采购单与应付。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { SUPPLIER_STATUS_LABELS, type Supplier, type SupplierStatus } from '@restaurant/shared'
import { supplierApi } from '../api/payable.api'

const queryClient = useQueryClient()
const keyword = ref('')
const status = ref<'' | SupplierStatus>('')
const page = ref(1)
const pageSize = 20

const { data, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['suppliers', keyword.value, status.value, page.value]),
  queryFn: () =>
    supplierApi.list({
      page: page.value,
      pageSize,
      ...(keyword.value.trim() ? { keyword: keyword.value.trim() } : {}),
      ...(status.value ? { status: status.value } : {}),
    }),
})

const totalPages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / pageSize)))
const unpaidTotal = computed(() =>
  (data.value?.list ?? []).reduce((sum, row) => sum + row.unpaidBalance, 0),
)
const money = (n: number) => `¥${n.toFixed(2)}`

const open = ref(false)
const editing = ref<Supplier | null>(null)
const form = ref({ name: '', contactName: '', phone: '', note: '' })
const formError = ref('')

function openCreate() {
  editing.value = null
  form.value = { name: '', contactName: '', phone: '', note: '' }
  formError.value = ''
  open.value = true
}
function openEdit(row: Supplier) {
  editing.value = row
  form.value = { name: row.name, contactName: row.contactName, phone: row.phone, note: row.note }
  formError.value = ''
  open.value = true
}
async function submit() {
  formError.value = ''
  const name = form.value.name.trim()
  if (!name) {
    formError.value = '供应商名称不能为空'
    return
  }
  const payload = {
    name,
    contactName: form.value.contactName.trim(),
    phone: form.value.phone.trim(),
    note: form.value.note.trim(),
  }
  try {
    if (editing.value) {
      await supplierApi.update(editing.value.id, payload)
    } else {
      await supplierApi.create(payload)
    }
    await queryClient.invalidateQueries({ queryKey: ['suppliers'] })
    open.value = false
    toast.success(editing.value ? '供应商已更新' : '供应商已新增')
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存失败'
  }
}

async function toggleStatus(row: Supplier) {
  const next: SupplierStatus = row.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'
  try {
    await supplierApi.update(row.id, { status: next })
    await queryClient.invalidateQueries({ queryKey: ['suppliers'] })
    toast.success(next === 'ACTIVE' ? '已恢复合作' : '已停用（历史单据与应付保留）')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">供应商</h2>
        <p class="text-xs text-muted-foreground">
          总部维护的供应商主数据：门店建采购单时从这里选，名称统一后应付才能按供应商合并看；停用不影响历史单据与应付。
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2 whitespace-nowrap">
        <button class="h-9 rounded-md border px-3 text-sm" :disabled="isFetching" @click="refetch()">
          {{ isFetching ? '刷新中…' : '刷新' }}
        </button>
        <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate()">
          新增供应商
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <input
        v-model="keyword"
        placeholder="搜索供应商名称"
        class="h-9 w-56 rounded-md border bg-background px-3"
        aria-label="搜索供应商"
        @keyup.enter="page = 1"
      />
      <select v-model="status" class="h-9 rounded-md border bg-background px-2" aria-label="状态筛选">
        <option value="">全部状态</option>
        <option v-for="(label, key) in SUPPLIER_STATUS_LABELS" :key="key" :value="key">{{ label }}</option>
      </select>
      <span v-if="data" class="text-xs text-muted-foreground">
        共 {{ data.total }} 家 · 当前页未付合计 {{ money(unpaidTotal) }}
      </span>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="overflow-x-auto rounded-lg border bg-card">
        <table class="w-full text-sm">
          <thead class="border-b text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 text-left font-medium">供应商</th>
              <th class="px-3 py-2 text-left font-medium">联系人</th>
              <th class="px-3 py-2 text-left font-medium">电话</th>
              <th class="px-3 py-2 text-right font-medium">累计应付</th>
              <th class="px-3 py-2 text-right font-medium">未付余额</th>
              <th class="px-3 py-2 text-left font-medium">状态</th>
              <th class="px-3 py-2 text-left font-medium">备注</th>
              <th class="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            <tr v-for="row in data.list" :key="row.id">
              <td class="px-3 py-2 font-medium">{{ row.name }}</td>
              <td class="px-3 py-2 text-muted-foreground">{{ row.contactName || '—' }}</td>
              <td class="px-3 py-2 tabular-nums text-muted-foreground">{{ row.phone || '—' }}</td>
              <td class="px-3 py-2 text-right tabular-nums">{{ money(row.payableTotal) }}</td>
              <td class="px-3 py-2 text-right tabular-nums" :class="row.unpaidBalance > 0 ? 'font-medium text-destructive' : 'text-muted-foreground'">
                {{ money(row.unpaidBalance) }}
              </td>
              <td class="px-3 py-2">
                <span
                  class="rounded px-2 py-0.5 text-xs"
                  :class="row.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700' : 'bg-muted text-muted-foreground'"
                >
                  {{ SUPPLIER_STATUS_LABELS[row.status] }}
                </span>
              </td>
              <td class="px-3 py-2 text-muted-foreground">{{ row.note || '—' }}</td>
              <td class="px-3 py-2 text-right">
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openEdit(row)">编辑</button>
                <button class="ml-1 rounded border px-2 py-1 text-xs hover:bg-muted" @click="toggleStatus(row)">
                  {{ row.status === 'ACTIVE' ? '停用' : '恢复' }}
                </button>
              </td>
            </tr>
            <tr v-if="data.list.length === 0">
              <td colspan="8" class="px-3 py-10 text-center text-muted-foreground">
                还没有供应商，点右上角「新增供应商」建档（门店建采购单时就能选到）
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="flex items-center justify-end gap-2 text-xs text-muted-foreground">
        <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">上一页</button>
        <span>第 {{ page }} / {{ totalPages }} 页</span>
        <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page >= totalPages" @click="page += 1">下一页</button>
      </div>
    </template>

    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editing ? '编辑供应商' : '新增供应商' }}</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1">
            <span>供应商名称 *</span>
            <input v-model="form.name" maxlength="64" class="h-9 rounded-md border px-3" aria-label="供应商名称" />
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              <span>联系人</span>
              <input v-model="form.contactName" maxlength="32" class="h-9 rounded-md border px-3" aria-label="联系人" />
            </label>
            <label class="flex flex-col gap-1">
              <span>电话</span>
              <input v-model="form.phone" maxlength="32" class="h-9 rounded-md border px-3" aria-label="电话" />
            </label>
          </div>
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
  </section>
</template>
