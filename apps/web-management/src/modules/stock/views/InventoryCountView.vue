<script setup lang="ts">
/**
 * 盘点核对（管理端 web）：门店在桌面工作台录入盘点单（PENDING，只快照账面与实盘、不改库存），
 * 本端负责核对——确认（CONFIRM，按「实盘 − 提交时账面」差额调账写 COUNT_ADJUST 流水）
 * 或驳回（REJECT，原因必填、不改库存）。
 * 后端另有来源端硬拦：桌面端令牌调核对接口 403；本端不录入（录入在桌面工作台）。
 */
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  INVENTORY_COUNT_FLOW_NOTE,
  INVENTORY_COUNT_STATUSES,
  INVENTORY_COUNT_STATUS_LABELS,
  PAGE_ACCESS_PERMISSION,
  type InventoryCount,
  type InventoryCountStatus,
} from '@restaurant/shared'
import WriteSourceBadge from '@/shared/feedback/WriteSourceBadge.vue'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '@/modules/store/store-context'
import { stockApi } from '../api/stock.api'
import { formatBeijingDateTime } from '@/shared/utils/date'
import { initialStatus } from '@/shared/utils/route-status'

const queryClient = useQueryClient()
const auth = useAuthStore()
/** 核对写门槛：stock:adjust:write（财务只读，看不到核对按钮） */
const canReview = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.stockAdjust))

const { storeList, isCrossStore, storeId } = useStoreContext()
const route = useRoute()
/** 初始状态可由 URL `?status=` 带入（工作台待办中心直达筛选后的列表） */
const filterStatus = ref<'' | InventoryCountStatus>(initialStatus(route.query.status, INVENTORY_COUNT_STATUSES))
const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  status: filterStatus.value || undefined,
}))

async function invalidate(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ['inventory-counts'] })
  await queryClient.invalidateQueries({ queryKey: ['inventories'] })
  await queryClient.invalidateQueries({ queryKey: ['inventory-movements'] })
}

const { data, isPending, isError, error, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['inventory-counts', params.value]),
  queryFn: () => stockApi.counts(params.value),
})
const rows = computed<InventoryCount[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function statusClass(status: InventoryCountStatus): string {
  if (status === 'CONFIRMED') return 'text-green-600'
  if (status === 'REJECTED') return 'text-red-600'
  return 'text-amber-600'
}

// ---------- 详情 ----------
const detailOpen = ref(false)
const detail = ref<InventoryCount | null>(null)
const detailPending = ref(false)
async function openDetail(row: InventoryCount): Promise<void> {
  detailOpen.value = true
  detail.value = null
  detailPending.value = true
  try {
    detail.value = await stockApi.count(row.id)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载详情失败')
  } finally {
    detailPending.value = false
  }
}

// ---------- 核对（确认 / 驳回；驳回原因必填） ----------
const reviewTarget = ref<InventoryCount | null>(null)
const reviewAction = ref<'CONFIRM' | 'REJECT'>('CONFIRM')
const reviewOpen = ref(false)
const reviewNote = ref('')
const reviewError = ref('')
const reviewing = ref(false)

function askReview(row: InventoryCount, action: 'CONFIRM' | 'REJECT'): void {
  reviewTarget.value = row
  reviewAction.value = action
  reviewNote.value = ''
  reviewError.value = ''
  reviewOpen.value = true
}

async function doReview(): Promise<void> {
  const target = reviewTarget.value
  if (!target) return
  if (reviewAction.value === 'REJECT' && !reviewNote.value.trim()) {
    reviewError.value = '驳回必须填写原因'
    return
  }
  reviewing.value = true
  try {
    await stockApi.reviewCount(target.id, {
      action: reviewAction.value,
      ...(reviewNote.value.trim() ? { note: reviewNote.value.trim() } : {}),
    })
    await invalidate()
    toast.success(reviewAction.value === 'CONFIRM' ? '已确认盘点，库存按差额调整' : '已驳回盘点单')
    reviewOpen.value = false
    // 同步刷新详情弹窗（若打开）
    if (detailOpen.value && detail.value?.id === target.id) {
      detail.value = await stockApi.count(target.id)
    }
  } catch (err) {
    reviewError.value = err instanceof Error ? err.message : '核对失败'
  } finally {
    reviewing.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">盘点核对</h2>
      <p class="text-xs text-muted-foreground">{{ INVENTORY_COUNT_FLOW_NOTE }}</p>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border px-2" aria-label="门店">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="filterStatus" class="h-9 rounded-md border px-2">
        <option value="">全部状态</option>
        <option value="PENDING">{{ INVENTORY_COUNT_STATUS_LABELS.PENDING }}</option>
        <option value="CONFIRMED">{{ INVENTORY_COUNT_STATUS_LABELS.CONFIRMED }}</option>
        <option value="REJECTED">{{ INVENTORY_COUNT_STATUS_LABELS.REJECTED }}</option>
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
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">录入人</th>
            <th class="px-3 py-2 font-medium">提交时间</th>
            <th class="px-3 py-2 font-medium">核对人</th>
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
          <tr v-else-if="rows.length === 0"><td colspan="8" class="px-3 py-8 text-center text-muted-foreground">暂无盘点单</td></tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ row.countNo }}</td>
            <td class="px-3 py-2">{{ row.storeName ?? '—' }}</td>
            <td class="px-3 py-2"><span :class="statusClass(row.status)">{{ INVENTORY_COUNT_STATUS_LABELS[row.status] }}</span></td>
            <td class="px-3 py-2 text-xs">{{ row.createdByName }}</td>
            <td class="px-3 py-2 text-xs">{{ formatBeijingDateTime(row.createdAt) }}</td>
            <td class="px-3 py-2 text-xs">{{ row.reviewedByName ?? '—' }}</td>
            <td class="px-3 py-2"><WriteSourceBadge :source="row.source" /></td>
            <td class="px-3 py-2">
              <div class="flex gap-1 text-xs">
                <button class="rounded border px-2 py-1" @click="openDetail(row)">详情</button>
                <template v-if="canReview && row.status === 'PENDING'">
                  <button class="rounded bg-primary px-2 py-1 text-primary-foreground" @click="askReview(row, 'CONFIRM')">确认</button>
                  <button class="rounded border px-2 py-1" @click="askReview(row, 'REJECT')">驳回</button>
                </template>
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

    <!-- 盘点单详情 -->
    <div v-if="detailOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[80vh] w-[640px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="text-base font-semibold">盘点单详情{{ detail ? ` · ${detail.countNo}` : '' }}</h3>
          <button class="rounded border px-2 py-1 text-sm" @click="detailOpen = false">关闭</button>
        </div>
        <p v-if="detailPending" class="py-8 text-center text-sm text-muted-foreground">加载中…</p>
        <template v-else-if="detail">
          <div class="mb-3 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
            <span>状态：<span :class="statusClass(detail.status)">{{ INVENTORY_COUNT_STATUS_LABELS[detail.status] }}</span></span>
            <span class="flex items-center gap-1.5">录入人：{{ detail.createdByName }} <WriteSourceBadge :source="detail.source" /></span>
            <span>提交时间：{{ formatBeijingDateTime(detail.createdAt) }}</span>
            <span v-if="detail.reviewedByName" class="flex items-center gap-1.5">
              核对人：{{ detail.reviewedByName }}
              <WriteSourceBadge v-if="detail.reviewedSource" :source="detail.reviewedSource" />
            </span>
            <span v-if="detail.reviewedAt">核对时间：{{ formatBeijingDateTime(detail.reviewedAt) }}</span>
            <span v-if="detail.note" class="col-span-2">备注：{{ detail.note }}</span>
            <span v-if="detail.reviewNote" class="col-span-2">核对意见：{{ detail.reviewNote }}</span>
          </div>
          <div class="flex-1 overflow-y-auto rounded-md border">
            <table class="w-full text-left text-sm">
              <thead class="sticky top-0 border-b bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th class="px-3 py-2 font-medium">商品</th>
                  <th class="px-3 py-2 font-medium">账面</th>
                  <th class="px-3 py-2 font-medium">实盘</th>
                  <th class="px-3 py-2 font-medium">差额</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in detail.items ?? []" :key="item.id" class="border-b last:border-b-0">
                  <td class="px-3 py-2">{{ item.goodsName }}（{{ item.unit }}）</td>
                  <td class="px-3 py-2">{{ item.bookQuantity }}</td>
                  <td class="px-3 py-2">{{ item.countedQuantity }}</td>
                  <td class="px-3 py-2" :class="item.diff < 0 ? 'text-red-600' : item.diff > 0 ? 'text-green-600' : ''">
                    {{ item.diff > 0 ? '+' : '' }}{{ item.diff }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="canReview && detail.status === 'PENDING'" class="mt-4 flex justify-end gap-2">
            <button class="h-9 rounded-md border px-4 text-sm" @click="askReview(detail, 'REJECT')">驳回</button>
            <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="askReview(detail, 'CONFIRM')">确认盘点</button>
          </div>
        </template>
      </div>
    </div>

    <!-- 核对确认弹窗（驳回原因 / 核对意见输入） -->
    <div v-if="reviewOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" @click.self="reviewOpen = false">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="doReview">
        <h3 class="text-base font-semibold">{{ reviewAction === 'CONFIRM' ? '确认盘点' : '驳回盘点单' }}</h3>
        <p class="mt-2 text-sm text-muted-foreground">
          {{ reviewAction === 'CONFIRM'
            ? `确认盘点单 ${reviewTarget?.countNo ?? ''}？将按「实盘 − 提交时账面」的差额调整库存并写盘点流水。`
            : `驳回盘点单 ${reviewTarget?.countNo ?? ''}？库存不变，门店可重新录入。` }}
        </p>
        <label class="mt-4 flex flex-col gap-1 text-sm">
          <span>{{ reviewAction === 'REJECT' ? '驳回原因（必填）' : '核对意见（选填）' }}</span>
          <input
            v-model="reviewNote"
            class="h-9 rounded-md border px-3"
            :placeholder="reviewAction === 'REJECT' ? '如：实盘数与现场复核不一致' : '如：核对无误'"
          />
        </label>
        <p v-if="reviewError" class="mt-2 text-xs text-destructive">{{ reviewError }}</p>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="reviewOpen = false">取消</button>
          <button
            type="submit"
            class="h-9 rounded-md px-4 text-sm text-primary-foreground disabled:opacity-40"
            :class="reviewAction === 'REJECT' ? 'bg-destructive' : 'bg-primary'"
            :disabled="reviewing"
          >{{ reviewAction === 'CONFIRM' ? '确认盘点' : '确认驳回' }}</button>
        </div>
      </form>
    </div>
  </section>
</template>
