<script setup lang="ts">
/**
 * 采购入库：超管/店长建采购单（草稿），审核后入库并更新库存台账。
 * 金额由服务端按数量×单价计算，前端不提交金额；未审核的草稿不影响库存。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PAGE_ACCESS_PERMISSION,
  PURCHASE_ORDER_STATUS_LABELS,
  WEIGHTED_AVERAGE_COST_NOTE,
  type CreatePurchaseInput,
  type Goods,
  type PurchaseOrder,
  type PurchaseOrderStatus,
} from '@restaurant/shared'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'
import WriteSourceBadge from '@/shared/feedback/WriteSourceBadge.vue'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { storeApi } from '@/modules/store/api/store.api'
import { useStoreContext } from '@/modules/store/store-context'
import { stockApi } from '../api/stock.api'

const queryClient = useQueryClient()
const auth = useAuthStore()
/** B1：财务只读采购单——前端隐藏建单/审核入口（后端仍有静态角色门槛兜底） */
const canWrite = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.stockPurchases))

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const filterStatus = ref<'' | PurchaseOrderStatus>('')
const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  status: filterStatus.value || undefined,
}))

const { data, isPending, isFetching } = useQuery({
  queryKey: computed(() => ['purchases', params.value]),
  queryFn: () => stockApi.purchases(params.value),
})
const rows = computed<PurchaseOrder[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function formatMoney(n: number): string {
  return `¥${n.toFixed(2)}`
}

async function invalidate(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ['purchases'] })
  await queryClient.invalidateQueries({ queryKey: ['inventories'] })
}

// ---------- 审核入库（统一 ConfirmDialog） ----------
const approveTarget = ref<PurchaseOrder | null>(null)
const approveOpen = ref(false)
function askApprove(row: PurchaseOrder): void {
  approveTarget.value = row
  approveOpen.value = true
}
async function doApprove(): Promise<void> {
  const target = approveTarget.value
  if (!target) return
  try {
    await stockApi.approvePurchase(target.id)
    await invalidate()
    toast.success('已审核入库，库存台账已更新')
    approveOpen.value = false
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '审核失败')
  }
}

// ---------- 详情 ----------
const detailOpen = ref(false)
const detail = ref<PurchaseOrder | null>(null)
async function openDetail(row: PurchaseOrder): Promise<void> {
  try {
    detail.value = await stockApi.purchase(row.id)
    detailOpen.value = true
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载详情失败')
  }
}

// ---------- 新建采购单 ----------
interface DraftItem { goodsId: string; quantity: number | undefined; unitCost: number | undefined }
const createOpen = ref(false)
const createStoreId = ref('')
const supplierName = ref('')
const note = ref('')
const items = ref<DraftItem[]>([{ goodsId: '', quantity: undefined, unitCost: undefined }])
const createError = ref('')
const creating = ref(false)

// 品牌商品库候选（E7：关键词搜索 + 翻页累加，不再只取前 100 条）
const goodsKeyword = ref('')
const goodsPage = ref(1)
const allGoods = ref<Goods[]>([])
const goodsTotal = ref(0)
const { data: goodsData, isFetching: goodsFetching } = useQuery({
  queryKey: computed(() => ['goods-for-purchase', goodsKeyword.value, goodsPage.value]),
  queryFn: () => storeApi.goods({ page: goodsPage.value, pageSize: 100, keyword: goodsKeyword.value || undefined }),
  enabled: computed(() => createOpen.value),
})
// 每页结果合并进本地列表（按 id 去重），翻页不清空，关键词切换时重置
watch(goodsData, (d) => {
  if (!d) return
  goodsTotal.value = d.total
  const seen = new Set(allGoods.value.map((g) => g.id))
  allGoods.value = [...allGoods.value, ...d.list.filter((g) => !seen.has(g.id))]
})
watch(goodsKeyword, () => {
  goodsPage.value = 1
  allGoods.value = []
  goodsTotal.value = 0
})
const goodsList = computed<Goods[]>(() => allGoods.value)
const hasMoreGoods = computed(() => allGoods.value.length < goodsTotal.value)
function loadMoreGoods(): void {
  if (!hasMoreGoods.value || goodsFetching.value) return
  goodsPage.value += 1
}

function openCreate(): void {
  // 建单门店默认跟随当前门店（顶栏/本页筛选），当前是「全部门店」时才退回范围内第一家；避免筛选在 B 店却建到 A 店
  createStoreId.value = storeId.value || storeList.value[0]?.id || ''
  supplierName.value = ''
  note.value = ''
  items.value = [{ goodsId: '', quantity: undefined, unitCost: undefined }]
  createError.value = ''
  allGoods.value = []
  goodsPage.value = 1
  createOpen.value = true
}

function addItem(): void {
  items.value.push({ goodsId: '', quantity: undefined, unitCost: undefined })
}
function removeItem(index: number): void {
  if (items.value.length > 1) items.value.splice(index, 1)
}

async function submitCreate(): Promise<void> {
  createError.value = ''
  if (!createStoreId.value) {
    createError.value = '请选择入库门店'
    return
  }
  const cleaned: CreatePurchaseInput['items'] = []
  for (const item of items.value) {
    if (!item.goodsId) {
      createError.value = '每行都要选择商品'
      return
    }
    if (!item.quantity || item.quantity <= 0) {
      createError.value = '入库数量须大于 0'
      return
    }
    if (!item.unitCost || item.unitCost <= 0) {
      createError.value = '采购单价须大于 0'
      return
    }
    cleaned.push({ goodsId: item.goodsId, quantity: item.quantity, unitCost: item.unitCost })
  }
  creating.value = true
  try {
    await stockApi.createPurchase({
      storeId: createStoreId.value,
      supplierName: supplierName.value.trim() || undefined,
      note: note.value.trim() || undefined,
      items: cleaned,
    })
    await invalidate()
    createOpen.value = false
    toast.success('采购单已创建，审核后入库')
  } catch (err) {
    createError.value = err instanceof Error ? err.message : '创建失败'
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">采购入库</h2>
        <p class="text-xs text-muted-foreground">建单后审核入库；审核时按移动加权平均更新库存成本。</p>
      </div>
      <button v-if="canWrite" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate">新建采购单</button>
    </div>

    <p class="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">{{ WEIGHTED_AVERAGE_COST_NOTE }}</p>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border px-2" aria-label="门店">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="filterStatus" class="h-9 rounded-md border px-2">
        <option value="">全部状态</option>
        <option value="DRAFT">待审核</option>
        <option value="APPROVED">已入库</option>
      </select>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="page = 1">查询</button>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">单号</th>
            <th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">供应商</th>
            <th class="px-3 py-2 font-medium">金额</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">操作人</th>
            <th class="px-3 py-2 font-medium">来源端</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="8" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="rows.length === 0"><td colspan="8" class="px-3 py-8 text-center text-muted-foreground">暂无采购单</td></tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ row.orderNo }}</td>
            <td class="px-3 py-2">{{ row.storeName ?? '—' }}</td>
            <td class="px-3 py-2">{{ row.supplierName ?? '—' }}</td>
            <td class="px-3 py-2">{{ formatMoney(row.totalAmount) }}</td>
            <td class="px-3 py-2">
              <span :class="row.status === 'APPROVED' ? 'text-green-600' : 'text-amber-600'">
                {{ PURCHASE_ORDER_STATUS_LABELS[row.status] }}
              </span>
            </td>
            <td class="px-3 py-2 text-xs">{{ row.operatorName }}</td>
            <td class="px-3 py-2"><WriteSourceBadge :source="row.source" /></td>
            <td class="px-3 py-2">
              <div class="flex gap-1 text-xs">
                <button class="rounded border px-2 py-1" @click="openDetail(row)">详情</button>
                <button v-if="canWrite && row.status === 'DRAFT'" class="rounded bg-primary px-2 py-1 text-primary-foreground" @click="askApprove(row)">审核入库</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span>共 {{ total }} 条</span>
      <div class="flex gap-2">
        <button class="rounded border px-3 py-1" :disabled="page <= 1" @click="page -= 1">上一页</button>
        <button class="rounded border px-3 py-1" :disabled="page * 20 >= total" @click="page += 1">下一页</button>
      </div>
    </div>

    <!-- 新建采购单 -->
    <div v-if="createOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="flex max-h-[85vh] w-[640px] flex-col rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitCreate">
        <h3 class="mb-4 text-base font-semibold">新建采购单</h3>
        <div class="flex flex-wrap gap-3">
          <label class="flex flex-1 flex-col gap-1 text-sm">
            <span>入库门店</span>
            <select v-model="createStoreId" class="h-9 rounded-md border px-2">
              <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <label class="flex flex-1 flex-col gap-1 text-sm">
            <span>供应商（选填）</span>
            <input v-model="supplierName" class="h-9 rounded-md border px-3" placeholder="供应商名称" />
          </label>
        </div>

        <div class="mt-4 flex items-center justify-between">
          <span class="text-sm font-medium">入库明细</span>
          <button type="button" class="rounded border px-2 py-1 text-xs" @click="addItem">+ 添加一行</button>
        </div>
        <input v-model="goodsKeyword" class="mt-2 h-9 rounded-md border px-3 text-sm" placeholder="搜索商品名/编码，供下方选择" />
        <button v-if="hasMoreGoods" type="button" class="mt-1 text-xs text-primary" :disabled="goodsFetching" @click="loadMoreGoods">
          {{ goodsFetching ? '加载中…' : '加载更多商品' }}
        </button>

        <div class="mt-2 max-h-[320px] flex-1 space-y-2 overflow-y-auto">
          <div v-for="(item, index) in items" :key="index" class="flex items-center gap-2 rounded-md border p-2">
            <select v-model="item.goodsId" class="h-9 min-w-0 flex-1 rounded-md border px-2 text-sm">
              <option value="">选择商品</option>
              <option v-for="g in goodsList" :key="g.id" :value="g.id">{{ g.name }}（{{ g.unit }}）</option>
            </select>
            <input v-model.number="item.quantity" type="number" step="0.001" min="0" class="h-9 w-24 rounded-md border px-2 text-sm" placeholder="数量" />
            <input v-model.number="item.unitCost" type="number" step="0.01" min="0" class="h-9 w-24 rounded-md border px-2 text-sm" placeholder="单价" />
            <span class="w-20 shrink-0 text-right text-xs text-muted-foreground">
              {{ item.quantity && item.unitCost ? formatMoney(item.quantity * item.unitCost) : '—' }}
            </span>
            <button type="button" class="rounded border px-2 py-1 text-xs" :disabled="items.length <= 1" @click="removeItem(index)">删</button>
          </div>
        </div>

        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>备注（选填）</span>
          <input v-model="note" class="h-9 rounded-md border px-3" placeholder="采购备注" />
        </label>
        <p v-if="createError" class="mt-2 text-xs text-destructive">{{ createError }}</p>

        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="createOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="creating">保存草稿</button>
        </div>
      </form>
    </div>

    <!-- 详情 -->
    <div v-if="detailOpen && detail" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[80vh] w-[600px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="text-base font-semibold">采购单详情 · {{ detail.orderNo }}</h3>
          <button class="rounded border px-2 py-1 text-sm" @click="detailOpen = false">关闭</button>
        </div>
        <div class="mb-4 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
          <span>状态：{{ PURCHASE_ORDER_STATUS_LABELS[detail.status] }}</span>
          <span>金额：{{ formatMoney(detail.totalAmount) }}</span>
          <span class="flex items-center gap-1.5">建单人：{{ detail.operatorName }} <WriteSourceBadge :source="detail.source" /></span>
          <span>供应商：{{ detail.supplierName ?? '—' }}</span>
          <span v-if="detail.approvedByName" class="flex items-center gap-1.5">
            审核入库：{{ detail.approvedByName }} <WriteSourceBadge :source="detail.approvedSource" />
          </span>
          <span v-if="detail.approvedAt">审核时间：{{ new Date(detail.approvedAt).toLocaleString('zh-CN') }}</span>
        </div>
        <div class="flex-1 overflow-y-auto rounded-md border">
          <table class="w-full text-left text-sm">
            <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th class="px-3 py-2 font-medium">商品</th>
                <th class="px-3 py-2 font-medium">数量</th>
                <th class="px-3 py-2 font-medium">单价</th>
                <th class="px-3 py-2 font-medium">金额</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in detail.items ?? []" :key="item.id" class="border-b last:border-b-0">
                <td class="px-3 py-2">{{ item.goodsName }}</td>
                <td class="px-3 py-2">{{ item.quantity }} {{ item.unit }}</td>
                <td class="px-3 py-2">{{ formatMoney(item.unitCost) }}</td>
                <td class="px-3 py-2">{{ formatMoney(item.amount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <ConfirmDialog
      v-model:open="approveOpen"
      title="审核入库"
      :description="`确认审核入库？单据 ${approveTarget?.orderNo ?? ''} 将写入库存并按移动加权平均更新成本。`"
      confirm-text="确认入库"
      @confirm="doApprove"
    />
  </section>
</template>
