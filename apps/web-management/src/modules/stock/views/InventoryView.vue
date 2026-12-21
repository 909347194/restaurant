<script setup lang="ts">
/**
 * 库存台账：按门店 × 商品查看库存数量与移动加权平均成本，可导出；
 * 点某行下钻查看该商品的库存流水。库存为参考值，沽清以店员手工置为准。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  INVENTORY_MOVEMENT_TYPE_LABELS,
  INVENTORY_SCOPE_NOTE,
  PAGE_ACCESS_PERMISSION,
  type Inventory,
  type InventoryMovement,
} from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '@/modules/store/store-context'
import { stockApi } from '../api/stock.api'
import { exportExcel } from '@/shared/utils/export-excel'
import WriteSourceBadge from '@/shared/feedback/WriteSourceBadge.vue'

const queryClient = useQueryClient()
const auth = useAuthStore()
/** B1/B3：盘点调整为库存写入口，超管 + 门店管理层（店长/经理/厨师长/副厨师长）可见（财务只读） */
const canAdjust = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.stockAdjust))

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const keyword = ref('')
const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  keyword: keyword.value || undefined,
}))

const { data, isPending, isFetching } = useQuery({
  queryKey: computed(() => ['inventories', params.value]),
  queryFn: () => stockApi.inventories(params.value),
})
const rows = computed<Inventory[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function formatMoney(n: number): string {
  return `¥${n.toFixed(2)}`
}

async function onExport(): Promise<void> {
  // 分页拉全量，不再只取前 100 条导致财务对账缺数据；有限并发（每批 3 页）兼顾速度与压力。
  const first = await stockApi.inventories({ ...params.value, page: 1, pageSize: 100 })
  const pages = Math.ceil(first.total / 100)
  const MAX_PAGES = 50 // 上限 5000 条，防止无筛选导出拖垮接口
  if (pages > MAX_PAGES) {
    toast.error(`当前共 ${first.total} 条，超出单次导出上限 5000 条，请缩小筛选范围后重试`)
    return
  }
  const all = [...first.list]
  const CONCURRENCY = 3
  for (let p = 2; p <= pages; p += CONCURRENCY) {
    const batch = Array.from(
      { length: Math.min(CONCURRENCY, pages - p + 1) },
      (_, i) => stockApi.inventories({ ...params.value, page: p + i, pageSize: 100 }),
    )
    const chunks = await Promise.all(batch)
    for (const chunk of chunks) all.push(...chunk.list)
  }
  await exportExcel(`库存台账_${new Date().toISOString().slice(0, 10)}.xlsx`, [
    {
      name: '库存台账',
      headers: ['门店', '商品编码', '商品名称', '单位', '库存数量', '平均成本', '库存金额', '更新时间'],
      rows: all.map((r) => ({
        门店: r.storeName ?? '',
        商品编码: r.goodsCode,
        商品名称: r.goodsName,
        单位: r.unit,
        库存数量: r.quantity,
        平均成本: r.avgCost,
        库存金额: Number(r.amount.toFixed(2)),
        更新时间: r.updatedAt,
      })),
    },
  ])
}

// 流水下钻
const movementsOpen = ref(false)
const movementTarget = ref<Inventory | null>(null)
const movementRows = computed<InventoryMovement[]>(() => movementData.value?.list ?? [])
const { data: movementData, isPending: movementPending } = useQuery({
  queryKey: computed(() => [
    'inventory-movements',
    movementTarget.value?.storeId,
    movementTarget.value?.goodsId,
  ]),
  queryFn: () =>
    movementTarget.value
      ? stockApi.movements({
          storeId: movementTarget.value.storeId,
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

// ---------- B3 盘点调整 ----------
const adjustOpen = ref(false)
const adjustTarget = ref<Inventory | null>(null)
const adjustQuantity = ref<number | undefined>(undefined)
const adjustReason = ref('')
const adjustError = ref('')
const adjusting = ref(false)
function openAdjust(row: Inventory): void {
  adjustTarget.value = row
  adjustQuantity.value = row.quantity
  adjustReason.value = ''
  adjustError.value = ''
  adjustOpen.value = true
}
async function submitAdjust(): Promise<void> {
  const target = adjustTarget.value
  if (!target) return
  if (adjustQuantity.value === undefined || adjustQuantity.value < 0) {
    adjustError.value = '盘点数量须为非负数'
    return
  }
  if (!adjustReason.value.trim()) {
    adjustError.value = '请填写盘点原因（如：误审核纠正、盘盈、盘亏）'
    return
  }
  adjusting.value = true
  try {
    await stockApi.adjustInventory({
      storeId: target.storeId,
      goodsId: target.goodsId,
      targetQuantity: adjustQuantity.value,
      reason: adjustReason.value.trim(),
    })
    await queryClient.invalidateQueries({ queryKey: ['inventories'] })
    await queryClient.invalidateQueries({ queryKey: ['inventory-movements'] })
    toast.success('盘点已保存')
    adjustOpen.value = false
  } catch (err) {
    adjustError.value = err instanceof Error ? err.message : '盘点失败'
  } finally {
    adjusting.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">库存台账</h2>
        <p class="text-xs text-muted-foreground">{{ INVENTORY_SCOPE_NOTE }}</p>
      </div>
      <button class="h-9 rounded-md border px-4 text-sm" :disabled="rows.length === 0" @click="onExport">
        导出 Excel
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border px-2" aria-label="门店">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <input v-model="keyword" class="h-9 w-48 rounded-md border px-3" placeholder="商品名 / 编码" />
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="page = 1">查询</button>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">商品</th>
            <th class="px-3 py-2 font-medium">库存数量</th>
            <th class="px-3 py-2 font-medium">平均成本</th>
            <th class="px-3 py-2 font-medium">库存金额</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无库存数据，采购审核入库后自动生成</td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2">{{ row.storeName ?? '—' }}</td>
            <td class="px-3 py-2">
              <span class="font-medium">{{ row.goodsName }}</span>
              <span class="ml-2 text-xs text-muted-foreground">{{ row.goodsCode }} · {{ row.unit }}</span>
            </td>
            <td class="px-3 py-2 font-medium">{{ row.quantity }}</td>
            <td class="px-3 py-2">{{ formatMoney(row.avgCost) }}</td>
            <td class="px-3 py-2">{{ formatMoney(row.amount) }}</td>
            <td class="px-3 py-2">
              <div class="flex gap-1">
                <button class="rounded border px-2 py-1 text-xs" @click="openMovements(row)">流水</button>
                <button v-if="canAdjust" class="rounded border px-2 py-1 text-xs" @click="openAdjust(row)">盘点</button>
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

    <!-- 流水下钻 -->
    <div v-if="movementsOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[80vh] w-[640px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="text-base font-semibold">
            库存流水 · {{ movementTarget?.goodsName }}
          </h3>
          <button class="rounded border px-2 py-1 text-sm" @click="movementsOpen = false">关闭</button>
        </div>
        <div class="flex-1 overflow-y-auto rounded-md border">
          <table class="w-full text-left text-sm">
            <thead class="sticky top-0 border-b bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th class="px-3 py-2 font-medium">时间</th>
                <th class="px-3 py-2 font-medium">类型</th>
                <th class="px-3 py-2 font-medium">数量变动</th>
                <th class="px-3 py-2 font-medium">变动后成本</th>
                <th class="px-3 py-2 font-medium">原因</th>
                <th class="px-3 py-2 font-medium">操作人</th>
                <th class="px-3 py-2 font-medium">来源端</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="movementPending"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
              <tr v-else-if="movementRows.length === 0"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无流水</td></tr>
              <tr v-for="m in movementRows" :key="m.id" class="border-b last:border-b-0">
                <td class="px-3 py-2 text-xs">{{ new Date(m.createdAt).toLocaleString('zh-CN') }}</td>
                <td class="px-3 py-2 text-xs">{{ INVENTORY_MOVEMENT_TYPE_LABELS[m.type] }}</td>
                <td class="px-3 py-2">{{ m.qtyDelta > 0 ? '+' : '' }}{{ m.qtyDelta }}</td>
                <td class="px-3 py-2">{{ formatMoney(m.avgCostAfter) }}</td>
                <td class="px-3 py-2 text-xs">{{ m.reason ?? '—' }}</td>
                <td class="px-3 py-2 text-xs">{{ m.operatorName }}</td>
                <td class="px-3 py-2"><WriteSourceBadge :source="m.source" /></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- B3 盘点调整 -->
    <div v-if="adjustOpen && adjustTarget" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitAdjust">
        <h3 class="mb-1 text-base font-semibold">盘点调整 · {{ adjustTarget.goodsName }}</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          {{ adjustTarget.storeName }} · 当前账面 {{ adjustTarget.quantity }} {{ adjustTarget.unit }}。填写实盘数量，差额将记入库存流水。
        </p>
        <label class="flex flex-col gap-1 text-sm">
          <span>实盘数量（{{ adjustTarget.unit }}）</span>
          <input v-model.number="adjustQuantity" type="number" step="0.001" min="0" class="h-9 rounded-md border px-3" />
        </label>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>盘点原因（必填，审计留痕）</span>
          <input v-model="adjustReason" class="h-9 rounded-md border px-3" placeholder="如：误审核纠正 / 盘盈 / 盘亏" />
        </label>
        <p v-if="adjustError" class="mt-2 text-xs text-destructive">{{ adjustError }}</p>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="adjustOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="adjusting">保存盘点</button>
        </div>
      </form>
    </div>
  </section>
</template>
