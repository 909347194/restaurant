<script setup lang="ts">
/** 门店菜品：按门店查看在售菜单、上架菜品、在总部价格范围内改价与上下架。 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  STORE_GOODS_STATUS_LABELS,
  type Store,
  type StoreGoods,
  type StoreGoodsStatus,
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
const statusFilter = ref<'' | StoreGoodsStatus>('')
const { data, isPending } = useQuery({
  queryKey: computed(() => ['store-goods', storeId.value, keyword.value, statusFilter.value]),
  queryFn: () => storeId.value
    ? storeApi.storeGoods(storeId.value, {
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
  await queryClient.invalidateQueries({ queryKey: ['store-goods', storeId.value] })
}

// 上架弹窗：从「本店可上架菜品」里选，不再手填菜品 ID
const addOpen = ref(false)
const addKeyword = ref('')
const addForm = ref({ goodsId: '', price: undefined as number | undefined })
const addError = ref('')
const { data: available, isPending: availablePending } = useQuery({
  queryKey: computed(() => ['available-goods', storeId.value, addKeyword.value]),
  queryFn: () => storeId.value
    ? storeApi.availableGoods(storeId.value, {
        page: 1, pageSize: 100, keyword: addKeyword.value || undefined,
      })
    : Promise.resolve({ list: [], total: 0 }),
  enabled: computed(() => addOpen.value && !!storeId.value),
})
const availableList = computed(() => available.value?.list ?? [])
const selectedGoods = computed(() => availableList.value.find((d) => d.id === addForm.value.goodsId) ?? null)

watch(
  () => addForm.value.goodsId,
  () => { addForm.value.price = undefined },
)
function openAdd() {
  addForm.value = { goodsId: '', price: undefined }
  addKeyword.value = ''
  addError.value = ''
  addOpen.value = true
}
async function submitAdd() {
  addError.value = ''
  if (!addForm.value.goodsId) {
    addError.value = '请先选择一个菜品'
    return
  }
  try {
    await storeApi.addStoreGoods(storeId.value, {
      goodsId: addForm.value.goodsId,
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
function startEdit(sd: StoreGoods) {
  editingPrice.value = sd.id
  priceDraft.value = sd.price
}
async function savePrice(sd: StoreGoods) {
  try {
    await storeApi.updateStoreGoods(storeId.value, sd.id, { price: priceDraft.value })
    await invalidate()
    editingPrice.value = null
    toast.success('价格已更新')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '改价失败')
  }
}
async function setStatus(sd: StoreGoods, next: StoreGoodsStatus, okText: string) {
  try {
    await storeApi.updateStoreGoods(storeId.value, sd.id, { status: next })
    await invalidate()
    toast.success(okText)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}
/** 下架 / 重新上架（对外不可售 / 可售） */
function toggleStatus(sd: StoreGoods) {
  const next: StoreGoodsStatus = sd.status === 'ON_SALE' ? 'OFF_SALE' : 'ON_SALE'
  return setStatus(sd, next, next === 'ON_SALE' ? '已上架' : '已下架')
}
/** 沽清（卖完）：在售 → 售罄，顾客端立即显示售罄、不可下单；售罄态可一键恢复在售 */
function markSoldOut(sd: StoreGoods) {
  return setStatus(sd, 'SOLD_OUT', '已沽清（售罄）')
}
function restoreOnSale(sd: StoreGoods) {
  return setStatus(sd, 'ON_SALE', '已恢复在售')
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">门店菜品</h2>
        <p class="text-xs text-muted-foreground">查看门店在售菜品与价格；改价必须在总部给定范围内。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="!storeId" @click="openAdd">上架菜品</button>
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
            <td class="px-3 py-2">{{ sd.goods?.name ?? sd.goodsId }}</td>
            <td class="px-3 py-2 text-xs">{{ sd.goods?.category ?? '—' }}</td>
            <td class="px-3 py-2 text-xs">{{ sd.goods ? `¥${sd.goods.minPrice.toFixed(2)} ~ ${sd.goods.maxPrice.toFixed(2)}` : '—' }}</td>
            <td class="px-3 py-2">
              <input v-if="editingPrice === sd.id" v-model.number="priceDraft" type="number" step="0.01" class="h-8 w-20 rounded-md border px-2" />
              <template v-else>
                <span class="font-medium" :class="sd.priceOutOfRange ? 'text-destructive' : ''">¥{{ sd.price.toFixed(2) }}</span>
                <p v-if="sd.priceOutOfRange" class="text-[10px] text-destructive">超出总部现价范围</p>
              </template>
            </td>
            <td class="px-3 py-2 text-xs">
              <span
                class="rounded border px-1.5 py-0.5"
                :class="sd.status === 'SOLD_OUT' ? 'border-amber-500/40 bg-amber-500/10 text-amber-700' : sd.status === 'OFF_SALE' ? 'bg-muted text-muted-foreground' : 'border-green-500/40 bg-green-500/10 text-green-700'"
              >{{ STORE_GOODS_STATUS_LABELS[sd.status] }}</span>
            </td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1 text-xs">
                <button v-if="editingPrice === sd.id" class="rounded border px-2 py-1" @click="savePrice(sd)">保存</button>
                <button v-else class="rounded border px-2 py-1" @click="startEdit(sd)">改价</button>
                <button v-if="sd.status === 'ON_SALE'" class="rounded border px-2 py-1" @click="markSoldOut(sd)">沽清</button>
                <button v-if="sd.status === 'SOLD_OUT'" class="rounded border px-2 py-1" @click="restoreOnSale(sd)">恢复在售</button>
                <button class="rounded border px-2 py-1" @click="toggleStatus(sd)">{{ sd.status === 'ON_SALE' || sd.status === 'SOLD_OUT' ? '下架' : '上架' }}</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="addOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="flex max-h-[80vh] w-[520px] flex-col rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitAdd">
        <h3 class="mb-4 text-base font-semibold">上架菜品到{{ selectedStore?.name ?? '本店' }}</h3>
        <input v-model="addKeyword" class="h-9 rounded-md border px-3 text-sm" placeholder="搜索菜名 / 编码" />
        <p class="mt-2 text-xs text-muted-foreground">只显示本店被授权上架、且尚未上架的菜品</p>
        <div class="mt-3 min-h-[200px] flex-1 overflow-y-auto rounded-md border">
          <p v-if="availablePending" class="px-3 py-8 text-center text-sm text-muted-foreground">加载中…</p>
          <p v-else-if="availableList.length === 0" class="px-3 py-8 text-center text-sm text-muted-foreground">没有可上架的菜品</p>
          <button
            v-for="d in availableList"
            :key="d.id"
            type="button"
            class="flex w-full items-center justify-between gap-3 border-b px-3 py-2 text-left text-sm last:border-b-0"
            :class="addForm.goodsId === d.id ? 'bg-primary/10' : 'hover:bg-muted'"
            @click="addForm.goodsId = d.id"
          >
            <span class="font-medium">{{ d.name }}</span>
            <span class="shrink-0 text-xs text-muted-foreground">
              {{ d.category ?? '—' }} · 指导价 ¥{{ d.guidePrice.toFixed(2) }} · ¥{{ d.minPrice.toFixed(2) }}~{{ d.maxPrice.toFixed(2) }}
            </span>
          </button>
        </div>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>售价（留空取指导价{{ selectedGoods ? ` ¥${selectedGoods.guidePrice.toFixed(2)}` : '' }}）</span>
          <input v-model.number="addForm.price" type="number" step="0.01" class="h-9 rounded-md border px-3" />
        </label>
        <p v-if="addError" class="mt-2 text-xs text-destructive">{{ addError }}</p>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="addOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="!addForm.goodsId">上架</button>
        </div>
      </form>
    </div>
  </section>
</template>
