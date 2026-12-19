<script setup lang="ts">
/**
 * 订单管理（一期）：门店代客下单 + 订单列表 + 状态流转。
 * 下单按门店当前售价写死快照；称重商品录入重量，金额由后端计算。
 */
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  ORDER_ADJUSTMENT_TYPE_LABELS,
  ORDER_DINE_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUS_TRANSITIONS,
  PAYMENT_METHOD_LABELS,
  PAGE_ACCESS,
  SELECT_MODE_LABELS,
  type CreateOrderInput,
  type GoodsSku,
  type OptionGroup,
  type Order,
  type OrderStatus,
  type OrderTargetStatus,
  type PaymentMethod,
  type Store,
  type StoreGoods,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { orderApi } from '../api/order.api'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'

const queryClient = useQueryClient()
const router = useRouter()
const authStore = useAuthStore()
const canManageAdjustment = computed(() => authStore.hasAnyRole([...PAGE_ACCESS.orderAdjustments]))

// 门店列表（下单与筛选共用）
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed<Store[]>(() => stores.value ?? [])
const storeName = (id: string) => storeList.value.find((s) => s.id === id)?.name ?? '—'

// ---------- 订单列表 ----------
const filterStoreId = ref<string>('')
const filterStatus = ref<'' | OrderStatus>('')
const keyword = ref('')
const page = ref(1)
const params = computed(() => ({
  page: page.value, pageSize: 20,
  storeId: filterStoreId.value || undefined,
  status: filterStatus.value || undefined,
  keyword: keyword.value || undefined,
}))
const { data, isPending, isError } = useQuery({
  queryKey: computed(() => ['orders', params.value]),
  queryFn: () => orderApi.list(params.value),
})
const rows = computed<Order[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function invalidate() {
  return queryClient.invalidateQueries({ queryKey: ['orders'] })
}

// ---------- 下单弹窗 ----------
const createOpen = ref(false)
const orderStoreId = ref<string>('')
const dineType = ref<NonNullable<CreateOrderInput['dineType']>>('DINE_IN')
const tableNo = ref('')
const remark = ref('')
const createError = ref('')

// 该店在售商品（下单选品）
const { data: saleGoods, isPending: salePending } = useQuery({
  queryKey: computed(() => ['store-goods-for-order', orderStoreId.value]),
  queryFn: () => orderStoreId.value
    ? storeApi.storeGoods(orderStoreId.value, { page: 1, pageSize: 100, status: 'ON_SALE' })
    : Promise.resolve({ list: [], total: 0 }),
  enabled: computed(() => createOpen.value && !!orderStoreId.value),
})
const saleList = computed<StoreGoods[]>(() => saleGoods.value?.list ?? [])

// 切换门店时清空购物车与配置缓存，避免跨店残留
watch(orderStoreId, () => {
  cart.value = {}
  configs.value = {}
  expanded.value = null
})

/** 选中项：storeGoodsId -> 数量/重量 + 规格/选项/行备注 */
type CartEntry = { qty: number; weight: number; skuId: string; optionIds: string[]; remark: string }
const EMPTY_ENTRY: CartEntry = { qty: 0, weight: 0, skuId: '', optionIds: [], remark: '' }
const cart = ref<Record<string, CartEntry>>({})
function entry(id: string): CartEntry {
  if (!cart.value[id]) cart.value[id] = { ...EMPTY_ENTRY, optionIds: [] }
  return cart.value[id]!
}
function setQty(id: string, value: number) {
  entry(id).qty = Math.max(0, value)
}
function setWeight(id: string, value: number) {
  entry(id).weight = Math.max(0, value)
}

// 按需加载商品配置：只有点「选规格/口味」才请求，避免下单页 N+1
const configs = ref<Record<string, { skus: GoodsSku[]; groups: OptionGroup[] }>>({})
const expanded = ref<string | null>(null)
async function ensureConfig(sg: StoreGoods) {
  if (configs.value[sg.id]) {
    expanded.value = expanded.value === sg.id ? null : sg.id
    return
  }
  try {
    const [skus, groups] = await Promise.all([
      storeApi.skus(sg.goodsId),
      storeApi.optionGroups(sg.goodsId),
    ])
    configs.value[sg.id] = { skus, groups }
    // 有规格时默认选第一个，减少一步操作（用户可改）
    if (skus.length > 0 && !entry(sg.id).skuId) entry(sg.id).skuId = skus[0]!.id
    expanded.value = sg.id
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载规格失败')
  }
}
/** 该商品是否需要配置（有规格或有启用选项组） */
function needsConfig(sg: StoreGoods): boolean {
  const c = configs.value[sg.id]
  if (!c) return false
  return c.skus.length > 0 || c.groups.some((g) => g.status === 'ENABLED')
}
/** 行单价 = 门店基准价 + 规格差价 + Σ选项加价 */
function unitPrice(sg: StoreGoods): number {
  const e = entry(sg.id)
  const cfg = configs.value[sg.id]
  const skuAdj = cfg?.skus.find((s) => s.id === e.skuId)?.priceAdjust ?? 0
  const enabledIds = new Set(
    (cfg?.groups ?? []).filter((g) => g.status === 'ENABLED').flatMap((g) => (g.options ?? []).filter((o) => o.status === 'ENABLED').map((o) => o.id)),
  )
  const optAdj = (cfg?.groups ?? []).flatMap((g) => g.options ?? []).filter((o) => e.optionIds.includes(o.id) && enabledIds.has(o.id)).reduce((sum, o) => sum + o.priceAdjust, 0)
  return Math.round((sg.price + skuAdj + optAdj) * 100) / 100
}

function lineAmount(sg: StoreGoods): number {
  const e = entry(sg.id)
  if (sg.goods?.pricingType === 'WEIGHTED') return Math.round(unitPrice(sg) * e.weight * 100) / 100
  return Math.round(unitPrice(sg) * e.qty * 100) / 100
}

function isOptionChecked(sgId: string, optionId: string): boolean {
  return entry(sgId).optionIds.includes(optionId)
}
function toggleOption(sgId: string, group: OptionGroup, optionId: string, checked: boolean) {
  const e = entry(sgId)
  const idsInGroup = new Set((group.options ?? []).map((o) => o.id))
  const others = e.optionIds.filter((id) => !idsInGroup.has(id))
  if (group.selectMode === 'SINGLE') {
    e.optionIds = checked ? [...others, optionId] : others
  } else {
    const inGroup = e.optionIds.filter((id) => idsInGroup.has(id))
    const next = checked ? [...new Set([...inGroup, optionId])] : inGroup.filter((id) => id !== optionId)
    e.optionIds = [...others, ...next]
  }
}
const cartTotal = computed(() =>
  saleList.value.reduce((sum, sg) => sum + (cart.value[sg.id] ? lineAmount(sg) : 0), 0),
)
const cartCount = computed(() =>
  saleList.value.reduce((sum, sg) => {
    const e = entry(sg.id)
    return sum + (sg.goods?.pricingType === 'WEIGHTED' ? (e.weight > 0 ? 1 : 0) : (e.qty > 0 ? 1 : 0))
  }, 0),
)

function openCreate() {
  orderStoreId.value = filterStoreId.value || storeList.value[0]?.id || ''
  dineType.value = 'DINE_IN'
  tableNo.value = ''
  remark.value = ''
  cart.value = {}
  configs.value = {}
  expanded.value = null
  createError.value = ''
  createOpen.value = true
}

async function submitCreate() {
  createError.value = ''
  if (!orderStoreId.value) { createError.value = '请选择门店'; return }
  if (cartCount.value === 0) { createError.value = '请至少选择一样商品并填写数量/重量'; return }

  // 已选商品若未展开过配置，先补加载并默认选第一档规格，避免用户不点开就被后端拦
  for (const sg of saleList.value) {
    const e = entry(sg.id)
    const weighted = sg.goods?.pricingType === 'WEIGHTED'
    if (!(weighted ? e.weight > 0 : e.qty > 0) || configs.value[sg.id]) continue
    try {
      const [skus, groups] = await Promise.all([
        storeApi.skus(sg.goodsId),
        storeApi.optionGroups(sg.goodsId),
      ])
      configs.value[sg.id] = { skus, groups }
      if (skus.length > 0) e.skuId = skus[0]!.id
    } catch (err) {
      createError.value = err instanceof Error ? err.message : '加载商品规格失败'
      return
    }
  }

  const items: CreateOrderInput['items'] = []
  for (const sg of saleList.value) {
    const e = entry(sg.id)
    const weighted = sg.goods?.pricingType === 'WEIGHTED'
    if (!weighted && e.qty <= 0) continue
    if (weighted && e.weight <= 0) continue

    const cfg = configs.value[sg.id]
    // 前端先拦一道：有规格必选、单选/必选组规则；后端仍会兜底校验
    if (cfg && cfg.skus.length > 0 && !e.skuId) {
      createError.value = `请为「${sg.goods?.name ?? '商品'}」选择规格`
      return
    }
    if (cfg) {
      for (const g of cfg.groups.filter((x) => x.status === 'ENABLED')) {
        const chosen = g.options?.filter((o) => e.optionIds.includes(o.id)) ?? []
        if (g.required && chosen.length === 0) {
          createError.value = `请为「${sg.goods?.name ?? '商品'}」选择「${g.name}」`
          return
        }
        if (g.selectMode === 'SINGLE' && chosen.length > 1) {
          createError.value = `「${g.name}」为单选，只能选一项`
          return
        }
      }
    }
    const base = { storeGoodsId: sg.id, skuId: e.skuId || undefined, optionIds: e.optionIds.length ? [...e.optionIds] : undefined, remark: e.remark || undefined }
    if (weighted) items.push({ ...base, weight: e.weight })
    else items.push({ ...base, quantity: e.qty })
  }
  if (items.length === 0) { createError.value = '请填写数量或重量'; return }

  try {
    await orderApi.create({
      storeId: orderStoreId.value,
      items,
      dineType: dineType.value,
      tableNo: tableNo.value || undefined,
      remark: remark.value || undefined,
    })
    await invalidate()
    createOpen.value = false
    toast.success('下单成功')
  } catch (err) {
    createError.value = err instanceof Error ? err.message : '下单失败'
  }
}

// ---------- 订单详情 ----------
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

function goAdjustment() {
  if (!detail.value) return
  detailOpen.value = false
  void router.push({ name: 'finance-adjustments', query: { orderId: detail.value.id } })
}

// ---------- 状态流转与收款 ----------
const confirmOpen = ref(false)
/** 通用流转目标不含 PAID；PAID 走下面的专用收款弹窗，强制审计字段 */
type StatusAction = OrderTargetStatus
const pending = ref<{ order: Order; status: StatusAction } | null>(null)

const payOpen = ref(false)
const payingOrder = ref<Order | null>(null)
const payMethod = ref<PaymentMethod>('CASH')
const received = ref(0)
const payError = ref('')
const payChange = computed(() =>
  Math.round(((received.value || 0) - (payingOrder.value?.totalAmount ?? 0)) * 100) / 100,
)

/** 模板遍历 ORDER_STATUS_TRANSITIONS（含 PAID），在这里分流到收款弹窗或普通确认。 */
function askStatus(order: Order, status: OrderStatus) {
  if (status === 'PAID') {
    payingOrder.value = order
    payMethod.value = 'CASH'
    received.value = order.totalAmount
    payError.value = ''
    payOpen.value = true
    return
  }
  pending.value = { order, status: status as StatusAction }
  confirmOpen.value = true
}

async function submitPay() {
  const order = payingOrder.value
  if (!order) return
  payError.value = ''
  const amount = Math.round((received.value || 0) * 100) / 100
  if (!Number.isFinite(amount) || amount <= 0) { payError.value = '请输入实收金额'; return }
  if (amount < order.totalAmount) {
    payError.value = `实收不得低于订单金额 ¥${order.totalAmount.toFixed(2)}`
    return
  }
  try {
    await orderApi.pay(order.id, { paymentMethod: payMethod.value, receivedAmount: amount })
    await invalidate()
    payOpen.value = false
    if (detailOpen.value && detail.value?.id === order.id) {
      detail.value = await orderApi.detail(order.id)
    }
    toast.success('收款成功')
  } catch (err) {
    payError.value = err instanceof Error ? err.message : '收款失败'
  }
}

async function onConfirmStatus() {
  const p = pending.value
  confirmOpen.value = false
  pending.value = null
  if (!p) return
  try {
    await orderApi.updateStatus(p.order.id, { status: p.status })
    await invalidate()
    if (detailOpen.value && detail.value?.id === p.order.id) {
      detail.value = await orderApi.detail(p.order.id)
    }
    toast.success(`订单已更新为「${ORDER_STATUS_LABELS[p.status]}」`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '状态更新失败')
  }
}

const statusActionLabel: Record<OrderStatus, string> = {
  CREATED: '', PAID: '收款', PREPARING: '接单', COMPLETED: '完成', CANCELLED: '取消',
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">订单管理</h2>
        <p class="text-xs text-muted-foreground">门店代客下单、收款、完成。下单价格按门店当前售价写死快照。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate">新建订单</button>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-model="filterStoreId" class="h-9 rounded-md border px-2">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="filterStatus" class="h-9 rounded-md border px-2">
        <option value="">全部状态</option>
        <option v-for="(label, val) in ORDER_STATUS_LABELS" :key="val" :value="val">{{ label }}</option>
      </select>
      <input v-model="keyword" class="h-9 w-48 rounded-md border px-3" placeholder="单号 / 桌号" @keyup.enter="page = 1" />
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
            <td class="px-3 py-2 text-xs text-muted-foreground">{{ new Date(o.createdAt).toLocaleString() }}</td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1">
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openDetail(o.id)">详情</button>
                <button
                  v-for="next in (ORDER_STATUS_TRANSITIONS[o.status] ?? [])"
                  :key="next"
                  class="rounded border px-2 py-1 text-xs hover:bg-muted"
                  :class="next === 'CANCELLED' ? 'text-destructive' : ''"
                  @click="askStatus(o, next)"
                >{{ statusActionLabel[next] }}</button>
              </div>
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

    <!-- 下单弹窗 -->
    <div v-if="createOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[88vh] w-[680px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <h3 class="text-base font-semibold">新建订单</h3>
        <div class="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <label class="flex items-center gap-1">门店 *
            <select v-model="orderStoreId" class="h-9 rounded-md border px-2">
              <option value="">请选择</option>
              <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <label class="flex items-center gap-1">类型
            <select v-model="dineType" class="h-9 rounded-md border px-2">
              <option v-for="(label, val) in ORDER_DINE_TYPE_LABELS" :key="val" :value="val">{{ label }}</option>
            </select>
          </label>
          <label class="flex items-center gap-1">桌号
            <input v-model="tableNo" class="h-9 w-24 rounded-md border px-3" placeholder="选填" />
          </label>
        </div>

        <div class="mt-4 min-h-[220px] flex-1 overflow-y-auto rounded-md border">
          <p v-if="!orderStoreId" class="py-16 text-center text-sm text-muted-foreground">请先选择门店</p>
          <p v-else-if="salePending" class="py-16 text-center text-sm text-muted-foreground">加载在售商品…</p>
          <p v-else-if="saleList.length === 0" class="py-16 text-center text-sm text-muted-foreground">该门店暂无在售商品</p>
          <div v-else class="divide-y">
            <div v-for="sg in saleList" :key="sg.id" class="border-b last:border-b-0">
              <div class="flex items-center gap-3 px-3 py-2 text-sm">
                <div class="min-w-0 flex-1">
                  <div class="truncate">{{ sg.goods?.name ?? '商品' }}</div>
                  <div class="text-xs text-muted-foreground">
                    ¥{{ unitPrice(sg).toFixed(2) }}<span v-if="sg.goods?.pricingType === 'WEIGHTED'">/{{ sg.goods.unit }}</span>
                    · {{ sg.goods?.pricingType === 'WEIGHTED' ? '称重' : '计件' }}
                    <button class="ml-2 underline hover:text-primary" @click="ensureConfig(sg)">{{ expanded === sg.id ? '收起配置' : '规格/口味' }}</button>
                  </div>
                </div>
                <template v-if="sg.goods?.pricingType === 'WEIGHTED'">
                  <input
                    :value="entry(sg.id).weight || ''" type="number" step="0.001" min="0"
                    class="h-9 w-24 rounded-md border px-2" placeholder="重量"
                    @input="setWeight(sg.id, Number(($event.target as HTMLInputElement).value))"
                  />
                  <span class="w-10 text-xs text-muted-foreground">{{ sg.goods?.unit }}</span>
                </template>
                <template v-else>
                  <input
                    :value="entry(sg.id).qty || ''" type="number" step="1" min="0"
                    class="h-9 w-20 rounded-md border px-2" placeholder="数量"
                    @input="setQty(sg.id, Number(($event.target as HTMLInputElement).value))"
                  />
                </template>
                <span class="w-20 text-right">¥{{ lineAmount(sg).toFixed(2) }}</span>
              </div>
              <div v-if="expanded === sg.id" class="bg-muted/20 px-3 py-2 text-xs">
                <template v-if="configs[sg.id]">
                  <p v-if="!needsConfig(sg)" class="text-muted-foreground">该商品无规格与选项</p>
                  <div v-if="configs[sg.id]!.skus.length" class="mb-2 flex flex-wrap items-center gap-3">
                    <span class="text-muted-foreground">规格：</span>
                    <label v-for="s in configs[sg.id]!.skus" :key="s.id" class="inline-flex items-center gap-1">
                      <input v-model="entry(sg.id).skuId" type="radio" :name="`sku-${sg.id}`" :value="s.id" />
                      {{ s.name }}<span v-if="s.priceAdjust !== 0" class="text-muted-foreground">{{ s.priceAdjust > 0 ? '+' : '' }}{{ s.priceAdjust.toFixed(2) }}</span>
                    </label>
                  </div>
                  <div v-for="g in configs[sg.id]!.groups.filter((x) => x.status === 'ENABLED')" :key="g.id" class="mb-2 flex flex-wrap items-center gap-3">
                    <span class="text-muted-foreground">{{ g.name }}{{ g.required ? ' *' : '' }}（{{ SELECT_MODE_LABELS[g.selectMode] }}）：</span>
                    <label v-for="o in (g.options ?? []).filter((x) => x.status === 'ENABLED')" :key="o.id" class="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        :checked="isOptionChecked(sg.id, o.id)"
                        @change="toggleOption(sg.id, g, o.id, ($event.target as HTMLInputElement).checked)"
                      />
                      {{ o.name }}<span v-if="o.priceAdjust !== 0" class="text-muted-foreground">+{{ o.priceAdjust.toFixed(2) }}</span>
                    </label>
                  </div>
                  <label class="flex items-center gap-1">行备注<input v-model="entry(sg.id).remark" class="h-7 w-56 rounded border px-2" placeholder="选填" /></label>
                </template>
                <p v-else class="text-muted-foreground">加载中…</p>
              </div>
            </div>
          </div>
        </div>

        <label class="mt-3 flex flex-col gap-1 text-sm"><span>订单备注</span>
          <input v-model="remark" class="h-9 rounded-md border px-3" placeholder="选填" />
        </label>
        <div class="mt-2 flex items-center justify-between text-sm">
          <span class="text-muted-foreground">已选 {{ cartCount }} 项</span>
          <span class="font-semibold">合计 ¥{{ cartTotal.toFixed(2) }}</span>
        </div>
        <p v-if="createError" class="mt-2 text-xs text-destructive">{{ createError }}</p>
        <div class="mt-4 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="createOpen = false">取消</button>
          <button type="button" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="submitCreate">确认下单</button>
        </div>
      </div>
    </div>

    <!-- 订单详情 -->
    <div v-if="detailOpen && detail" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[80vh] w-[560px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <h3 class="text-base font-semibold">订单详情 · {{ detail.orderNo }}</h3>
        <div class="mt-3 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
          <span>门店：{{ storeName(detail.storeId) }}</span>
          <span>状态：{{ ORDER_STATUS_LABELS[detail.status] }}</span>
          <span>类型：{{ ORDER_DINE_TYPE_LABELS[detail.dineType] }}<template v-if="detail.tableNo"> · {{ detail.tableNo }}</template></span>
          <span>下单时间：{{ new Date(detail.createdAt).toLocaleString() }}</span>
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
                <td class="px-3 py-2">¥{{ item.unitPrice.toFixed(2) }}</td>
                <td class="px-3 py-2">{{ item.pricingType === 'WEIGHTED' ? `${item.weight} ${item.unit}` : `${item.quantity} ${item.unit}` }}</td>
                <td class="px-3 py-2">¥{{ item.lineAmount.toFixed(2) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="detail.adjustments?.length" class="mt-3 rounded-md border">
          <p class="border-b bg-muted/40 px-3 py-2 text-xs font-medium">售后调整（{{ detail.adjustments.length }}）</p>
          <div v-for="adj in detail.adjustments" :key="adj.id" class="border-b px-3 py-2 text-xs last:border-b-0">
            <div class="flex flex-wrap justify-between gap-2">
              <span>
                {{ ORDER_ADJUSTMENT_TYPE_LABELS[adj.type] }}
                <span class="font-medium">-¥{{ adj.amount.toFixed(2) }}</span>
              </span>
              <span class="text-muted-foreground">{{ adj.operatorName }} · {{ new Date(adj.createdAt).toLocaleString() }}</span>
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
        <div v-else-if="detail.paidAt" class="mt-3 text-xs text-muted-foreground">
          收款信息：历史订单未记录
        </div>

        <div class="mt-3 flex items-center justify-between text-sm">
          <span class="text-muted-foreground">订单金额 ¥{{ detail.totalAmount.toFixed(2) }}</span>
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
          <button
            v-for="next in (ORDER_STATUS_TRANSITIONS[detail.status] ?? [])"
            :key="next"
            class="h-9 rounded-md border px-4 text-sm"
            :class="next === 'CANCELLED' ? 'text-destructive' : ''"
            @click="askStatus(detail, next)"
          >{{ statusActionLabel[next] }}</button>
          <button class="h-9 rounded-md border px-4 text-sm" @click="detailOpen = false">关闭</button>
        </div>
      </div>
    </div>

    <!-- 收款弹窗：PAID 只能从这里写入，强制记录支付方式与实收 -->
    <div v-if="payOpen && payingOrder" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="w-[420px] rounded-xl border bg-card p-6 shadow-lg">
        <h3 class="text-base font-semibold">收款 · {{ payingOrder.orderNo }}</h3>
        <p class="mt-1 text-xs text-muted-foreground">订单金额 ¥{{ payingOrder.totalAmount.toFixed(2) }}</p>
        <label class="mt-4 flex flex-col gap-1 text-sm">
          <span>支付方式</span>
          <select v-model="payMethod" class="h-9 rounded-md border bg-background px-2">
            <option v-for="(label, val) in PAYMENT_METHOD_LABELS" :key="val" :value="val">{{ label }}</option>
          </select>
        </label>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>实收金额</span>
          <input v-model.number="received" type="number" step="0.01" min="0" class="h-9 rounded-md border bg-background px-2" />
        </label>
        <p class="mt-2 text-sm">
          找零：<span class="font-medium">{{ payChange >= 0 ? `¥${payChange.toFixed(2)}` : '实收不足' }}</span>
        </p>
        <p v-if="payError" class="mt-2 text-xs text-destructive">{{ payError }}</p>
        <div class="mt-4 flex justify-end gap-2">
          <button class="h-9 rounded-md border px-4 text-sm" @click="payOpen = false">取消</button>
          <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="submitPay">确认收款</button>
        </div>
      </div>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      title="确认状态变更"
      :description="pending ? `将订单「${pending.order.orderNo}」更新为「${ORDER_STATUS_LABELS[pending.status]}」？` : ''"
      :confirm-text="pending ? statusActionLabel[pending.status] : '确认'"
      :danger="pending?.status === 'CANCELLED'"
      @confirm="onConfirmStatus"
    />
  </section>
</template>
