<script setup lang="ts">
/**
 * 订单管理（店外管理端只读视图）。
 *
 * 边界：desktop 是店内操作主端，代客下单 / 收款 / 状态流转都在那里发生；
 * 本页只提供列表、详情、收款审计字段与售后登记入口，不做交易写入。
 * 后端接口仍由店内端使用，两端不直连——状态经 API 落地后各端按需读取。
 */
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  ORDER_ADJUSTMENT_TYPE_LABELS,
  ORDER_DINE_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAGE_ACCESS_PERMISSION,
  orderItemEffectiveAmount,
  orderItemEffectiveQuantity,
  type Order,
  type OrderItem,
  type OrderStatus,
} from '@restaurant/shared'
import { useStoreContext } from '@/modules/store/store-context'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { orderApi } from '../api/order.api'
import { formatBeijingDateTime } from '@/shared/utils/date'

const router = useRouter()
const authStore = useAuthStore()
/** 售后登记按功能权限码判定（order:adjust:write，2026-12-21 收口为超管；与后端同源，账号例外生效） */
const canManageAdjustment = computed(() => authStore.hasPermission(PAGE_ACCESS_PERMISSION.orderAdjustments))

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const storeName = (id: string) => storeList.value.find((s) => s.id === id)?.name ?? '—'

// ---------- 订单列表（只读） ----------
const filterStatus = ref<'' | OrderStatus>('')
const keyword = ref('')
const page = ref(1)

const route = useRoute()
const queryDate = (k: string) => {
  const v = route.query[k]
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
}
/** 下单时间范围（北京自然日，含两端）：从销售报表/资金日报下钻时由 ?from=&to= 带入 */
const dateFrom = ref(queryDate('from'))
const dateTo = ref(queryDate('to'))
/** 报表口径下钻：?paid=1 只看已收款单，让「报表订单数」与列表条数对得上 */
const paidOnly = ref(route.query.paid === '1')
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}
/** 契约是半开区间 [createdFrom, createdTo)，所以结束日按次日 00:00 传，避免漏掉 23:xx 的单 */
const createdRange = computed(() => ({
  createdFrom: dateFrom.value ? `${dateFrom.value}T00:00:00+08:00` : undefined,
  createdTo: dateTo.value ? `${nextDay(dateTo.value)}T00:00:00+08:00` : undefined,
}))
function resetDates() {
  dateFrom.value = ''
  dateTo.value = ''
  page.value = 1
}
// 顶栏/页内切店后回到第一页，避免停在高页码看到空列表
watch(storeId, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value, pageSize: 20,
  storeId: storeId.value || undefined,
  status: filterStatus.value || undefined,
  keyword: keyword.value || undefined,
  ...createdRange.value,
  paidOnly: paidOnly.value || undefined,
}))
const { data, isPending, isError, refetch, isFetching } = useQuery({
  queryKey: computed(() => ['orders', params.value]),
  queryFn: () => orderApi.list(params.value),
  // 门店端在另一终端持续落单/结账：营业时段后台每 30s 静默刷新，切回前台也会立即重取
  refetchInterval: 30_000,
})
const rows = computed<Order[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

// ---------- 订单详情（只读 + 售后入口） ----------
const detailOpen = ref(false)
const detail = ref<Order | null>(null)
async function openDetail(id: string) {
  try {
    detail.value = await orderApi.detail(id)
    detailOpen.value = true
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载订单失败')
  }
}
/** 称重菜待员工录入金额：weight 为空或有效金额 <= 0（与后端口径一致） */
function isPendingWeightItem(item: OrderItem): boolean {
  if (item.pricingType !== 'WEIGHTED') return false
  const effective = orderItemEffectiveAmount(item)
  const hasWeight = item.weight !== null && item.weight !== undefined && Number(item.weight) > 0
  return !hasWeight || effective <= 0
}

function goAdjustment() {
  if (!detail.value) return
  detailOpen.value = false
  void router.push({ name: 'finance-adjustments', query: { orderId: detail.value.id } })
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">订单管理 <span class="ml-1 text-xs font-normal text-muted-foreground">店外只读</span></h2>
        <p class="text-xs text-muted-foreground">
          下单、收款与状态流转在店内操作主端（desktop）完成；本页只做查询、审计与售后登记入口。
        </p>
      </div>
      <button class="h-9 rounded-md border px-3 text-sm" :disabled="isFetching" @click="refetch()">
        {{ isFetching ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border px-2" aria-label="门店">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="filterStatus" class="h-9 rounded-md border px-2">
        <option value="">全部状态</option>
        <option v-for="(label, val) in ORDER_STATUS_LABELS" :key="val" :value="val">{{ label }}</option>
      </select>
      <input v-model="keyword" class="h-9 w-48 rounded-md border px-3" placeholder="单号 / 桌号" @keyup.enter="page = 1" />
      <label class="text-xs text-muted-foreground">下单时间</label>
      <input v-model="dateFrom" type="date" class="h-9 rounded-md border bg-background px-2" aria-label="下单起始日" @change="page = 1" />
      <span class="text-xs text-muted-foreground">~</span>
      <input v-model="dateTo" type="date" class="h-9 rounded-md border bg-background px-2" aria-label="下单截止日" @change="page = 1" />
      <label class="flex items-center gap-1 text-xs text-muted-foreground">
        <input v-model="paidOnly" type="checkbox" aria-label="仅已收款" @change="page = 1" />
        仅已收款
      </label>
      <button v-if="dateFrom || dateTo" class="h-9 rounded-md border px-3 text-xs" @click="resetDates">清空时间</button>
      <button class="h-9 rounded-md border px-3" @click="page = 1">查询</button>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">单号</th><th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">类型/桌号</th><th class="px-3 py-2 font-medium">金额</th>
            <th class="px-3 py-2 font-medium">状态</th><th class="px-3 py-2 font-medium">下单时间</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError"><td colspan="7" class="px-3 py-8 text-center text-destructive">加载失败</td></tr>
          <tr v-else-if="rows.length === 0"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无订单</td></tr>
          <tr v-for="o in rows" :key="o.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ o.orderNo }}</td>
            <td class="px-3 py-2 text-xs">{{ storeName(o.storeId) }}</td>
            <td class="px-3 py-2 text-xs">{{ ORDER_DINE_TYPE_LABELS[o.dineType] }}<span v-if="o.tableNo"> · {{ o.tableNo }}</span></td>
            <td class="px-3 py-2">¥{{ o.totalAmount.toFixed(2) }}</td>
            <td class="px-3 py-2 text-xs">{{ ORDER_STATUS_LABELS[o.status] }}</td>
            <td class="px-3 py-2 text-xs text-muted-foreground">{{ formatBeijingDateTime(o.createdAt) }}</td>
            <td class="px-3 py-2">
              <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openDetail(o.id)">详情</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-end gap-3 text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
      <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">上一页</button>
      <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page * 20 >= total" @click="page += 1">下一页</button>
    </div>

    <!-- 订单详情：下单快照 + 收款审计 + 售后记录，全部只读 -->
    <div v-if="detailOpen && detail" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[80vh] w-[560px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <h3 class="text-base font-semibold">订单详情 · {{ detail.orderNo }}</h3>
        <div class="mt-3 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
          <span>门店：{{ storeName(detail.storeId) }}</span>
          <span>状态：{{ ORDER_STATUS_LABELS[detail.status] }}</span>
          <span>类型：{{ ORDER_DINE_TYPE_LABELS[detail.dineType] }}<template v-if="detail.tableNo"> · {{ detail.tableNo }}</template></span>
          <span>下单时间：{{ formatBeijingDateTime(detail.createdAt) }}</span>
        </div>
        <div class="mt-4 min-h-[120px] flex-1 overflow-y-auto rounded-md border">
          <table class="w-full text-left text-sm">
            <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
              <tr><th class="px-3 py-2">商品（快照）</th><th class="px-3 py-2">单价</th><th class="px-3 py-2">数量/重量</th><th class="px-3 py-2">小计</th></tr>
            </thead>
            <tbody>
              <tr v-for="item in (detail.items ?? [])" :key="item.id" class="border-b last:border-b-0">
                <td class="px-3 py-2">
                  {{ item.goodsName }}
                  <div v-if="item.skuName" class="text-xs text-muted-foreground">
                    {{ item.skuName }}<template v-if="item.skuPriceAdjust !== 0">（{{ item.skuPriceAdjust > 0 ? '+' : '' }}{{ item.skuPriceAdjust.toFixed(2) }}）</template>
                  </div>
                  <div v-for="m in item.modifiersSnapshot" :key="m.optionId" class="text-xs text-muted-foreground">
                    {{ m.groupName }} · {{ m.optionName }}<template v-if="m.priceAdjust !== 0"> +{{ m.priceAdjust.toFixed(2) }}</template>
                  </div>
                  <div v-if="item.remark" class="text-xs text-muted-foreground">备注：{{ item.remark }}</div>
                </td>
                <td class="px-3 py-2">
                  ¥{{ item.unitPrice.toFixed(2) }}<span
                    v-if="item.pricingType === 'WEIGHTED'"
                    class="text-xs text-muted-foreground"
                  >/{{ item.unit }}</span>
                </td>
                <td class="px-3 py-2">
                  <template v-if="item.pricingType === 'WEIGHTED'">
                    <span
                      :class="[
                        orderItemEffectiveQuantity(item) <= 0 ? 'text-muted-foreground line-through' : '',
                        isPendingWeightItem(item) && orderItemEffectiveQuantity(item) > 0 ? 'text-amber-700' : '',
                      ]"
                    >{{ isPendingWeightItem(item) && orderItemEffectiveQuantity(item) > 0 ? '待称重' : `${item.weight ?? '—'} ${item.unit}` }}</span>
                  </template>
                  <template v-else>
                    <span :class="orderItemEffectiveQuantity(item) <= 0 ? 'text-muted-foreground line-through' : ''">{{ orderItemEffectiveQuantity(item) }} {{ item.unit }}</span>
                    <span v-if="(item.voidedQuantity ?? 0) > 0" class="ml-1 rounded bg-amber-100 px-1 text-[11px] text-amber-800">已退×{{ item.voidedQuantity }}</span>
                  </template>
                  <div v-if="item.pricingType === 'WEIGHTED' && (item.voidedQuantity ?? 0) > 0" class="text-[11px] text-amber-700">已退整行</div>
                  <div v-if="item.voidReason" class="text-[11px] text-amber-700">未收款退菜：{{ item.voidReason }}</div>
                </td>
                <td
                  class="px-3 py-2"
                  :class="orderItemEffectiveQuantity(item) <= 0 ? 'text-muted-foreground line-through' : ''"
                >
                  <span v-if="isPendingWeightItem(item) && orderItemEffectiveQuantity(item) > 0" class="text-amber-700">待称重</span>
                  <template v-else>¥{{ orderItemEffectiveAmount(item).toFixed(2) }}</template>
                  <div v-if="(item.voidedAmount ?? 0) > 0" class="text-[11px] font-normal text-muted-foreground no-underline">原 ¥{{ item.lineAmount.toFixed(2) }}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="detail.adjustments?.length" class="mt-3 rounded-md border">
          <p class="border-b bg-muted/40 px-3 py-2 text-xs font-medium">售后调整（{{ detail.adjustments.length }}）</p>
          <div v-for="adj in detail.adjustments" :key="adj.id" class="border-b px-3 py-2 text-xs last:border-b-0">
            <div class="flex flex-wrap justify-between gap-2">
              <span>{{ ORDER_ADJUSTMENT_TYPE_LABELS[adj.type] }} <span class="font-medium">-¥{{ adj.amount.toFixed(2) }}</span></span>
              <span class="text-muted-foreground">{{ adj.operatorName }} · {{ formatBeijingDateTime(adj.createdAt) }}</span>
            </div>
            <div class="mt-1 text-muted-foreground">{{ adj.reason }}</div>
            <div v-if="adj.items?.length" class="mt-1 text-muted-foreground">
              退菜：{{ adj.items.map((i) => `${i.goodsName} ×${i.quantity}`).join('，') }}
            </div>
          </div>
        </div>

        <div v-if="detail.paymentMethod" class="mt-3 rounded-md border bg-muted/20 px-3 py-2 text-xs">
          <p class="font-medium">收款信息</p>
          <div class="mt-1 grid grid-cols-2 gap-1 text-muted-foreground">
            <span>方式：{{ PAYMENT_METHOD_LABELS[detail.paymentMethod] }}</span>
            <span>收款人：{{ detail.paidByName ?? '—' }}</span>
            <span>实收：¥{{ (detail.receivedAmount ?? 0).toFixed(2) }}</span>
            <span>找零：¥{{ (detail.changeAmount ?? 0).toFixed(2) }}</span>
          </div>
        </div>
        <div v-else-if="detail.paidAt" class="mt-3 text-xs text-muted-foreground">收款信息：历史订单未记录</div>

        <div class="mt-3 flex items-center justify-between text-sm">
          <span class="text-muted-foreground">
            订单金额 ¥{{ detail.totalAmount.toFixed(2) }}
            <span v-if="(detail.items ?? []).some(isPendingWeightItem)" class="ml-1 text-xs text-amber-700">（含称重菜，金额待员工录入）</span>
          </span>
          <span class="font-semibold">
            净额 ¥{{ (detail.totalAmount - (detail.adjustments ?? []).reduce((sum, a) => sum + a.amount, 0)).toFixed(2) }}
          </span>
        </div>
        <div class="mt-4 flex flex-wrap justify-end gap-2">
          <button
            v-if="canManageAdjustment"
            class="h-9 rounded-md border px-4 text-sm"
            @click="goAdjustment"
          >登记售后</button>
          <button class="h-9 rounded-md border px-4 text-sm" @click="detailOpen = false">关闭</button>
        </div>
      </div>
    </div>
  </section>
</template>
