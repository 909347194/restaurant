<script setup lang="ts">
/**
 * 门店工作台（店长/厨师长）· 库存台账：按本店查看库存数量与移动加权平均成本。
 * 点行下钻库存流水；「盘点录入」只提交盘点单（快照提交时账面与实盘，不改库存），
 * 核对确认/驳回在 web 管理端「盘点核对」（桌面端不提供核对按钮，后端有来源端硬拦）。
 * 台账与流水登录即可读（后端按数据范围过滤），盘点录入按钮由 canAdjust（stock:adjust:write）控制。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@restaurant/ui'
import {
  INVENTORY_COUNT_FLOW_NOTE,
  INVENTORY_MOVEMENT_TYPE_LABELS,
  INVENTORY_SCOPE_NOTE,
  type Inventory,
  type InventoryMovement,
} from '@restaurant/shared'
import type { HttpClient } from '@/api/http'
import { formatDateTime } from '@/shared/utils/date'
import { formatMoney } from '@/shared/utils/money'
import ErrorState from '@/shared/feedback/ErrorState.vue'
import { createStockApi } from '../api/stock.api'

const props = withDefaults(
  defineProps<{
    storeId: string
    apiClient: HttpClient
    /** 盘点录入按钮开关：stock:adjust:write */
    canAdjust?: boolean
  }>(),
  { canAdjust: false },
)

const stockApi = createStockApi(props.apiClient)
const queryClient = useQueryClient()
const canAdjust = computed(() => props.canAdjust)

const keyword = ref('')
const page = ref(1)
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: props.storeId,
  keyword: keyword.value || undefined,
}))

const { data, isPending, isFetching, isError, refetch } = useQuery({
  queryKey: computed(() => ['manager-inventories', props.storeId, params.value]),
  queryFn: () => stockApi.inventories(params.value),
  enabled: computed(() => !!props.storeId),
})
const rows = computed<Inventory[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function search(): void {
  page.value = 1
}

// ---------- 流水下钻 ----------
const movementsOpen = ref(false)
const movementTarget = ref<Inventory | null>(null)
const movements = computed<InventoryMovement[]>(() => movementData.value?.list ?? [])
const {
  data: movementData,
  isPending: movementPending,
  isError: movementError,
  refetch: refetchMovements,
} = useQuery({
  queryKey: computed(() => [
    'manager-inventory-movements',
    props.storeId,
    movementTarget.value?.goodsId,
  ]),
  queryFn: () =>
    movementTarget.value
      ? stockApi.movements({
          storeId: props.storeId,
          goodsId: movementTarget.value.goodsId,
          page: 1,
          pageSize: 50,
        })
      : Promise.resolve({ list: [], total: 0 }),
  enabled: computed(() => movementsOpen.value && !!movementTarget.value),
})
function openMovements(row: Inventory): void {
  movementTarget.value = row
  movementsOpen.value = true
}

// ---------- 盘点录入（提交盘点单，不改库存） ----------
const countOpen = ref(false)
const countTarget = ref<Inventory | null>(null)
const countedQuantity = ref<number | undefined>(undefined)
const countNote = ref('')
const countError = ref('')
const submitting = ref(false)
function openCount(row: Inventory): void {
  countTarget.value = row
  countedQuantity.value = row.quantity
  countNote.value = ''
  countError.value = ''
  countOpen.value = true
}
async function submitCount(): Promise<void> {
  const target = countTarget.value
  if (!target) return
  if (countedQuantity.value === undefined || countedQuantity.value < 0) {
    countError.value = '实盘数量须为非负数'
    return
  }
  submitting.value = true
  try {
    await stockApi.createCount({
      storeId: props.storeId,
      ...(countNote.value.trim() ? { note: countNote.value.trim() } : {}),
      items: [{ goodsId: target.goodsId, countedQuantity: countedQuantity.value }],
    })
    await queryClient.invalidateQueries({ queryKey: ['manager-counts', props.storeId] })
    toast.success('盘点单已提交，待管理端核对')
    countOpen.value = false
  } catch (err) {
    countError.value = err instanceof Error ? err.message : '盘点单提交失败'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">库存台账</h2>
      <p class="mt-1 text-xs text-muted-foreground">{{ INVENTORY_SCOPE_NOTE }}</p>
      <p class="mt-1 text-xs text-muted-foreground">{{ INVENTORY_COUNT_FLOW_NOTE }}</p>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <input
        v-model="keyword"
        class="h-10 w-56 rounded-lg border px-3"
        placeholder="商品名 / 编码"
        @keyup.enter="search"
      />
      <button class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground" @click="search">
        查询
      </button>
      <span class="text-xs text-muted-foreground">本店 · 共 {{ total }} 条</span>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">商品</th>
            <th class="px-3 py-2 font-medium">库存数量</th>
            <th class="px-3 py-2 font-medium">平均成本</th>
            <th class="px-3 py-2 font-medium">库存金额</th>
            <th class="px-3 py-2 font-medium">更新时间</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="6" class="px-3 py-8">
              <ErrorState message="库存台账加载失败" hint="请检查网络后重试" @retry="() => refetch()" />
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">
              暂无库存数据，采购审核入库后自动生成
            </td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2">
              <span class="font-medium">{{ row.goodsName }}</span>
              <span class="ml-2 text-xs text-muted-foreground">{{ row.goodsCode }} · {{ row.unit }}</span>
            </td>
            <td class="px-3 py-2 font-medium">{{ row.quantity }}</td>
            <td class="px-3 py-2">{{ formatMoney(row.avgCost) }}</td>
            <td class="px-3 py-2">{{ formatMoney(row.amount) }}</td>
            <td class="px-3 py-2 text-xs">{{ formatDateTime(row.updatedAt) }}</td>
            <td class="px-3 py-2">
              <div class="flex gap-1">
                <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="openMovements(row)">
                  流水
                </button>
                <button
                  v-if="canAdjust"
                  class="h-10 rounded-lg border px-3 text-sm hover:bg-muted"
                  @click="openCount(row)"
                >盘点录入</button>
              </div>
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

    <!-- 流水下钻 -->
    <Dialog v-model:open="movementsOpen">
      <DialogContent class="flex max-h-[80vh] w-[640px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <DialogHeader class="border-b px-6 py-4">
          <DialogTitle>库存流水 · {{ movementTarget?.goodsName ?? '' }}</DialogTitle>
        </DialogHeader>
        <div class="flex-1 overflow-y-auto px-6 py-5">
          <div class="rounded-lg border">
            <table class="w-full text-left text-sm">
              <thead class="sticky top-0 border-b bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th class="px-3 py-2 font-medium">时间</th>
                  <th class="px-3 py-2 font-medium">类型</th>
                  <th class="px-3 py-2 font-medium">数量变动</th>
                  <th class="px-3 py-2 font-medium">变动后成本</th>
                  <th class="px-3 py-2 font-medium">原因</th>
                  <th class="px-3 py-2 font-medium">操作人</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="movementPending">
                  <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
                </tr>
                <tr v-else-if="movementError">
                  <td colspan="6" class="px-3 py-8">
                    <ErrorState message="库存流水加载失败" card @retry="() => refetchMovements()" />
                  </td>
                </tr>
                <tr v-else-if="movements.length === 0">
                  <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无流水</td>
                </tr>
                <tr v-for="m in movements" :key="m.id" class="border-b last:border-b-0">
                  <td class="px-3 py-2 text-xs">{{ formatDateTime(m.createdAt) }}</td>
                  <td class="px-3 py-2 text-xs">{{ INVENTORY_MOVEMENT_TYPE_LABELS[m.type] }}</td>
                  <td class="px-3 py-2">{{ m.qtyDelta > 0 ? '+' : '' }}{{ m.qtyDelta }}</td>
                  <td class="px-3 py-2">{{ formatMoney(m.avgCostAfter) }}</td>
                  <td class="px-3 py-2 text-xs">{{ m.reason ?? '—' }}</td>
                  <td class="px-3 py-2 text-xs">{{ m.operatorName }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <!-- 盘点录入 -->
    <Dialog :open="countOpen && !!countTarget" @update:open="countOpen = $event">
      <DialogContent class="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>盘点录入 · {{ countTarget?.goodsName ?? '' }}</DialogTitle>
          <DialogDescription>
            当前账面 {{ countTarget?.quantity }} {{ countTarget?.unit }}。填写实盘数量后提交盘点单，
            <strong>不会立即改库存</strong>，由管理端核对确认后按差额调账。
          </DialogDescription>
        </DialogHeader>
        <form class="space-y-4" @submit.prevent="submitCount">
          <label class="flex flex-col gap-1 text-sm">
            <span>实盘数量（{{ countTarget?.unit }}）</span>
            <input
              v-model.number="countedQuantity"
              type="number"
              step="0.001"
              min="0"
              class="h-10 rounded-lg border px-3"
            />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>备注（选填，随盘点单提交，供核对参考）</span>
            <input
              v-model="countNote"
              class="h-10 rounded-lg border px-3"
              placeholder="如：月末盘点 / 盘亏说明"
            />
          </label>
          <p v-if="countError" class="text-xs text-destructive">{{ countError }}</p>
          <DialogFooter>
            <button type="button" class="h-10 rounded-lg border px-4 text-sm" @click="countOpen = false">
              取消
            </button>
            <button
              type="submit"
              class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40"
              :disabled="submitting"
            >提交盘点单</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
</template>
