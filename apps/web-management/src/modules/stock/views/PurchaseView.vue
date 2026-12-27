<script setup lang="ts">
/**
 * 采购入库核对（管理端 web）：门店在桌面工作台建单（DRAFT，收集信息），
 * 本端只负责核对入库（APPROVED，按移动加权平均更新库存成本）。
 * 后端另有来源端硬拦：桌面端令牌调审核接口 403；本端不建单（建单走工作台）。
 * 金额由服务端按数量×单价计算，前端不提交金额。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PAGE_ACCESS_PERMISSION,
  PURCHASE_ORDER_STATUSES,
  PURCHASE_ORDER_STATUS_LABELS,
  WEIGHTED_AVERAGE_COST_NOTE,
  type PurchaseOrder,
  type PurchaseOrderStatus,
} from '@restaurant/shared'
import {
  connectSocket,
  onPurchaseApproved,
  onPurchaseCreated,
  subscribeStores,
} from '@/api/socket'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'
import WriteSourceBadge from '@/shared/feedback/WriteSourceBadge.vue'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '@/modules/store/store-context'
import { stockApi } from '../api/stock.api'
import { formatBeijingDateTime } from '@/shared/utils/date'
import { initialStatus } from '@/shared/utils/route-status'

const queryClient = useQueryClient()
const auth = useAuthStore()
/** 核对入库写门槛：stock:purchase:write（财务只读，看不到核对按钮） */
const canApprove = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.stockPurchases))

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const route = useRoute()
/** 初始状态可由 URL `?status=` 带入（工作台待办中心直达筛选后的列表） */
const filterStatus = ref<'' | PurchaseOrderStatus>(initialStatus(route.query.status, PURCHASE_ORDER_STATUSES))
const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  status: filterStatus.value || undefined,
}))

const { data, isPending, isError, error, isFetching, refetch } = useQuery({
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

// ---------- 门店建单/入库实时同步：不必等手动查询或 60s 轮询 ----------
let stopCreated: (() => void) | null = null
let stopApproved: (() => void) | null = null
onMounted(() => {
  connectSocket()
  subscribeStores(storeList.value.map((s) => s.id))
  stopCreated = onPurchaseCreated((payload) => {
    void invalidate()
    toast.info('门店新建采购单', { description: `采购单 ${payload.orderNo} 待核对入库` })
  })
  stopApproved = onPurchaseApproved(() => {
    void invalidate()
  })
})
watch(
  () => storeList.value.map((s) => s.id).join(','),
  () => subscribeStores(storeList.value.map((s) => s.id)),
)
onUnmounted(() => {
  stopCreated?.()
  stopApproved?.()
})

// ---------- 核对入库（统一 ConfirmDialog） ----------
const approveTarget = ref<PurchaseOrder | null>(null)
const approveOpen = ref(false)
const approving = ref(false)
function askApprove(row: PurchaseOrder): void {
  approveTarget.value = row
  approveOpen.value = true
}
async function doApprove(): Promise<void> {
  const target = approveTarget.value
  if (!target || approving.value) return
  approving.value = true
  try {
    await stockApi.approvePurchase(target.id)
    await invalidate()
    toast.success('已核对入库，库存台账已更新')
    approveOpen.value = false
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '核对失败')
  } finally {
    approving.value = false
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

</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">采购入库核对</h2>
      <p class="text-xs text-muted-foreground">
        采购单由店长/经理、厨师长在收银台桌面工作台建单（收集信息）；本端负责核对入库，
        核对时按移动加权平均更新库存成本。
      </p>
    </div>

    <p class="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">{{ WEIGHTED_AVERAGE_COST_NOTE }}</p>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border px-2" aria-label="门店">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="filterStatus" class="h-9 rounded-md border px-2">
        <option value="">全部状态</option>
        <option value="DRAFT">待核对</option>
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
            <th class="px-3 py-2 font-medium">建单人</th>
            <th class="px-3 py-2 font-medium">来源端</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="8" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError">
            <td colspan="8" class="px-3 py-8 text-center text-destructive">
              读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
              <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
            </td>
          </tr>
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
                <button v-if="canApprove && row.status === 'DRAFT'" class="rounded bg-primary px-2 py-1 text-primary-foreground" @click="askApprove(row)">核对入库</button>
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
            核对人：{{ detail.approvedByName }} <WriteSourceBadge :source="detail.approvedSource" />
          </span>
          <span v-if="detail.approvedAt">核对时间：{{ formatBeijingDateTime(detail.approvedAt) }}</span>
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
      title="核对入库"
      :description="`确认核对入库？单据 ${approveTarget?.orderNo ?? ''} 将写入库存并按移动加权平均更新成本。`"
      confirm-text="确认入库"
      :loading="approving"
      @confirm="doApprove"
    />
  </section>
</template>
