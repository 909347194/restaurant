<script setup lang="ts">
/**
 * 门店工作台 · 盘点单（本店，只读）：本店已提交的盘点单列表与明细。
 *
 * 盘点由本工作台录入（PENDING）→ 管理端核对（CONFIRMED 按差额调账 / REJECTED 驳回并写原因）。
 * 桌面端不提供核对按钮；核对结果与核对人、驳回原因在这里只读查看。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@restaurant/ui'
import {
  INVENTORY_COUNT_FLOW_NOTE,
  INVENTORY_COUNT_STATUS_LABELS,
  type InventoryCount,
  type InventoryCountStatus,
} from '@restaurant/shared'
import type { HttpClient } from '@/api/http'
import { formatDateTime } from '@/shared/utils/date'
import ErrorState from '@/shared/feedback/ErrorState.vue'
import { createStockApi } from '../api/stock.api'

const props = defineProps<{
  storeId: string
  apiClient: HttpClient
}>()

const stockApi = createStockApi(props.apiClient)

const filterStatus = ref<'' | InventoryCountStatus>('')
const page = ref(1)
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: props.storeId,
  status: filterStatus.value || undefined,
}))

const { data, isPending, isFetching, isError, refetch } = useQuery({
  queryKey: computed(() => ['manager-counts', props.storeId, params.value]),
  queryFn: () => stockApi.counts(params.value),
  enabled: computed(() => !!props.storeId),
})
const rows = computed<InventoryCount[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function onFilterChange(): void {
  page.value = 1
}

function statusClass(status: InventoryCountStatus): string {
  if (status === 'CONFIRMED') return 'text-green-600'
  if (status === 'REJECTED') return 'text-red-600'
  return 'text-amber-600'
}

// ---------- 详情 ----------
const detailOpen = ref(false)
const detailTarget = ref<InventoryCount | null>(null)
const {
  data: detail,
  isPending: detailPending,
  isError: detailError,
  refetch: refetchDetail,
} = useQuery({
  queryKey: computed(() => ['manager-count-detail', detailTarget.value?.id]),
  queryFn: () =>
    detailTarget.value ? stockApi.count(detailTarget.value.id) : Promise.resolve(null),
  enabled: computed(() => detailOpen.value && !!detailTarget.value),
})
function openDetail(row: InventoryCount): void {
  detailTarget.value = row
  detailOpen.value = true
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">盘点单</h2>
      <p class="mt-1 text-xs text-muted-foreground">{{ INVENTORY_COUNT_FLOW_NOTE }}</p>
    </div>

    <div class="flex flex-wrap items-center gap-3 text-sm">
      <select
        v-model="filterStatus"
        class="h-10 rounded-lg border px-2"
        aria-label="盘点单状态"
        @change="onFilterChange"
      >
        <option value="">全部状态</option>
        <option value="PENDING">{{ INVENTORY_COUNT_STATUS_LABELS.PENDING }}</option>
        <option value="CONFIRMED">{{ INVENTORY_COUNT_STATUS_LABELS.CONFIRMED }}</option>
        <option value="REJECTED">{{ INVENTORY_COUNT_STATUS_LABELS.REJECTED }}</option>
      </select>
      <span class="text-xs text-muted-foreground">本店 · 共 {{ total }} 张</span>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">单号</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">录入人</th>
            <th class="px-3 py-2 font-medium">提交时间</th>
            <th class="px-3 py-2 font-medium">核对人</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="6" class="px-3 py-8">
              <ErrorState message="盘点单加载失败" hint="请检查网络后重试" @retry="() => refetch()" />
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">
              暂无盘点单，在「库存台账」行内点「盘点录入」提交
            </td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ row.countNo }}</td>
            <td class="px-3 py-2">
              <span :class="statusClass(row.status)">{{ INVENTORY_COUNT_STATUS_LABELS[row.status] }}</span>
            </td>
            <td class="px-3 py-2 text-xs">{{ row.createdByName }}</td>
            <td class="px-3 py-2 text-xs">{{ formatDateTime(row.createdAt) }}</td>
            <td class="px-3 py-2 text-xs">{{ row.reviewedByName ?? '—' }}</td>
            <td class="px-3 py-2">
              <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="openDetail(row)">
                详情
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
      <div class="flex gap-2">
        <button class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">
          上一页
        </button>
        <button
          class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40"
          :disabled="page * 20 >= total"
          @click="page += 1"
        >下一页</button>
      </div>
    </div>

    <!-- 盘点单详情 -->
    <Dialog v-model:open="detailOpen">
      <DialogContent class="flex max-h-[80vh] w-[640px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <DialogHeader class="border-b px-6 py-4">
          <DialogTitle>盘点单详情{{ detail ? ` · ${detail.countNo}` : '' }}</DialogTitle>
        </DialogHeader>
        <div class="flex-1 overflow-y-auto px-6 py-5">
          <p v-if="detailPending" class="py-8 text-center text-sm text-muted-foreground">加载中…</p>
          <ErrorState
            v-else-if="detailError"
            message="盘点单详情加载失败"
            card
            @retry="() => refetchDetail()"
          />
          <template v-else-if="detail">
            <div class="mb-3 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
              <span>状态：{{ INVENTORY_COUNT_STATUS_LABELS[detail.status] }}</span>
              <span>录入人：{{ detail.createdByName }}</span>
              <span>提交时间：{{ formatDateTime(detail.createdAt) }}</span>
              <span v-if="detail.reviewedByName">核对人：{{ detail.reviewedByName }}</span>
              <span v-if="detail.reviewedAt">核对时间：{{ formatDateTime(detail.reviewedAt) }}</span>
              <span v-if="detail.note" class="col-span-2">备注：{{ detail.note }}</span>
              <span v-if="detail.reviewNote" class="col-span-2">核对意见：{{ detail.reviewNote }}</span>
            </div>
            <div class="rounded-lg border">
              <table class="w-full text-left text-sm">
                <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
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
          </template>
        </div>
      </DialogContent>
    </Dialog>
  </section>
</template>
