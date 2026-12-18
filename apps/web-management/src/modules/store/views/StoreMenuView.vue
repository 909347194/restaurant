<script setup lang="ts">
/** 门店菜品：按门店查看在售菜单、上架菜品、在总部价格范围内改价与上下架。 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  STORE_DISH_STATUS_LABELS,
  type Store,
  type StoreDish,
  type StoreDishStatus,
} from '@restaurant/shared'
import { storeApi } from '../api/store.api'

const queryClient = useQueryClient()
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const selectedStoreId = ref<string>('')
watch(storeList, (list) => {
  if (!selectedStoreId.value && list.length > 0) selectedStoreId.value = list[0]!.id
}, { immediate: true })

const storeId = computed(() => selectedStoreId.value)
const keyword = ref('')
const statusFilter = ref<'' | StoreDishStatus>('')
const { data, isPending } = useQuery({
  queryKey: computed(() => ['store-dishes', storeId.value, keyword.value, statusFilter.value]),
  queryFn: () => storeId.value
    ? storeApi.storeDishes(storeId.value, {
        page: 1, pageSize: 100,
        keyword: keyword.value || undefined,
        status: statusFilter.value || undefined,
      })
    : Promise.resolve({ list: [], total: 0 }),
  enabled: computed(() => !!storeId.value),
})
const rows = computed(() => data.value?.list ?? [])

const selectedStore = computed<Store | null>(() =>
  storeList.value.find((s) => s.id === storeId.value) ?? null,
)

async function invalidate() {
  await queryClient.invalidateQueries({ queryKey: ['store-dishes', storeId.value] })
}

// 上架弹窗
const addOpen = ref(false)
const addForm = ref({ dishId: '', price: undefined as number | undefined })
const addError = ref('')
async function submitAdd() {
  addError.value = ''
  try {
    await storeApi.addStoreDish(storeId.value, {
      dishId: addForm.value.dishId,
      ...(addForm.value.price !== undefined ? { price: addForm.value.price } : {}),
    })
    await invalidate()
    addOpen.value = false
    toast.success('菜品已上架')
  } catch (err) {
    addError.value = err instanceof Error ? err.message : '上架失败'
  }
}

// 行内改价
const editingPrice = ref<string | null>(null)
const priceDraft = ref(0)
function startEdit(sd: StoreDish) {
  editingPrice.value = sd.id
  priceDraft.value = sd.price
}
async function savePrice(sd: StoreDish) {
  try {
    await storeApi.updateStoreDish(storeId.value, sd.id, { price: priceDraft.value })
    await invalidate()
    editingPrice.value = null
    toast.success('价格已更新')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '改价失败')
  }
}
async function toggleStatus(sd: StoreDish) {
  const next: StoreDishStatus = sd.status === 'ON_SALE' ? 'OFF_SALE' : 'ON_SALE'
  try {
    await storeApi.updateStoreDish(storeId.value, sd.id, { status: next })
    await invalidate()
    toast.success(next === 'ON_SALE' ? '已上架' : '已下架')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">门店菜品</h2>
        <p class="text-xs text-muted-foreground">查看门店在售菜品与价格；改价必须在总部给定范围内。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="!storeId" @click="addOpen = true">上架菜品</button>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-model="selectedStoreId" class="h-9 rounded-md border px-2">
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <input v-model="keyword" class="h-9 w-48 rounded-md border px-3" placeholder="菜名 / 编码" />
      <select v-model="statusFilter" class="h-9 rounded-md border px-2">
        <option value="">全部状态</option>
        <option value="ON_SALE">在售</option>
        <option value="OFF_SALE">下架</option>
        <option value="SOLD_OUT">售罄</option>
      </select>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">菜品</th><th class="px-3 py-2 font-medium">分类</th>
            <th class="px-3 py-2 font-medium">总部范围</th><th class="px-3 py-2 font-medium">本店售价</th>
            <th class="px-3 py-2 font-medium">状态</th><th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="rows.length === 0"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">本店暂无菜品，点击右上角上架</td></tr>
          <tr v-for="sd in rows" :key="sd.id" class="border-b last:border-b-0">
            <td class="px-3 py-2">{{ sd.dish?.name ?? sd.dishId }}</td>
            <td class="px-3 py-2 text-xs">{{ sd.dish?.category ?? '—' }}</td>
            <td class="px-3 py-2 text-xs">{{ sd.dish ? `¥${sd.dish.minPrice.toFixed(2)} ~ ${sd.dish.maxPrice.toFixed(2)}` : '—' }}</td>
            <td class="px-3 py-2">
              <input v-if="editingPrice === sd.id" v-model.number="priceDraft" type="number" step="0.01" class="h-8 w-20 rounded-md border px-2" />
              <span v-else class="font-medium">¥{{ sd.price.toFixed(2) }}</span>
            </td>
            <td class="px-3 py-2 text-xs">{{ sd.dish ? STORE_DISH_STATUS_LABELS[sd.status] : sd.status }}</td>
            <td class="px-3 py-2">
              <div class="flex gap-1 text-xs">
                <button v-if="editingPrice === sd.id" class="rounded border px-2 py-1" @click="savePrice(sd)">保存</button>
                <button v-else class="rounded border px-2 py-1" @click="startEdit(sd)">改价</button>
                <button class="rounded border px-2 py-1" @click="toggleStatus(sd)">{{ sd.status === 'ON_SALE' ? '下架' : '上架' }}</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="addOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[400px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitAdd">
        <h3 class="mb-4 text-base font-semibold">上架菜品到{{ selectedStore?.name ?? '本店' }}</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"><span>菜品 ID *</span><input v-model="addForm.dishId" class="h-9 rounded-md border px-3" placeholder="从菜品库复制菜品 ID" /></label>
          <label class="flex flex-col gap-1"><span>售价（留空取指导价）</span><input v-model.number="addForm.price" type="number" step="0.01" class="h-9 rounded-md border px-3" /></label>
          <p v-if="addError" class="text-xs text-destructive">{{ addError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="addOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">上架</button>
        </div>
      </form>
    </div>
  </section>
</template>
