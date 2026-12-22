<script setup lang="ts">
/**
 * 售后调整（2026-12-21 收口为超管专属）：登记退款、退菜、折扣并查询全店调整记录；
 * 财务已回归只读账务核对（报表/渠道结算单），不再进入售后通道；门店现场售后走收银台。
 * 金额口径来自 shared；退菜金额由后端按订单行快照计算，前端只提交订单行与数量。
 */
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  ORDER_ADJUSTMENT_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  type CreateOrderAdjustmentInput,
  type Order,
  type OrderAdjustment,
  type OrderAdjustmentType,
} from '@restaurant/shared'
import { Button } from '@restaurant/ui'
import { Card, CardContent, CardHeader, CardTitle } from '@restaurant/ui'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import { useStoreContext } from '@/modules/store/store-context'
import { adjustmentApi } from '@/modules/order/api/adjustment.api'
import { orderApi } from '@/modules/order/api/order.api'
import { formatBeijingDateTime } from '@/shared/utils/date'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const storeName = (id: string) => storeList.value.find((s) => s.id === id)?.name ?? '—'

const filterType = ref<'' | OrderAdjustmentType>('')
const filterOrderId = ref(typeof route.query.orderId === 'string' ? route.query.orderId : '')
/** 当前订单筛选可读展示：订单号（从订单详情取回；仅内部 uuid 时退化为短码） */
const filterOrderNo = ref('')
const page = ref(1)
watch(storeId, () => { page.value = 1 })
watch(filterType, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  type: filterType.value || undefined,
  orderId: filterOrderId.value || undefined,
}))

const { data, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['order-adjustments', params.value]),
  queryFn: () => adjustmentApi.list(params.value),
  refetchInterval: 30_000,
})
const rows = computed<OrderAdjustment[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

// 订单检索：finance 可跨店读取订单，输入单号/桌号后选择具体订单
const orderKeyword = ref('')
const { data: orderSearch } = useQuery({
  queryKey: computed(() => ['order-search-for-adjustment', orderKeyword.value]),
  queryFn: () =>
    orderKeyword.value
      ? orderApi.list({ keyword: orderKeyword.value, page: 1, pageSize: 20 })
      : Promise.resolve({ list: [], total: 0 }),
  enabled: computed(() => orderKeyword.value.trim().length > 0),
})
const orderOptions = computed<Order[]>(() => orderSearch.value?.list ?? [])

// 列表「按订单筛选」：同样按单号/桌号搜索选订单，不要求管理者手输订单 ID（UUID）
const filterOrderKeyword = ref('')
const { data: filterOrderSearch } = useQuery({
  queryKey: computed(() => ['order-search-for-adjustment-filter', filterOrderKeyword.value]),
  queryFn: () =>
    filterOrderKeyword.value
      ? orderApi.list({ keyword: filterOrderKeyword.value, page: 1, pageSize: 10 })
      : Promise.resolve({ list: [], total: 0 }),
  enabled: computed(() => filterOrderKeyword.value.trim().length > 0),
})
const filterOrderOptions = computed<Order[]>(() => filterOrderSearch.value?.list ?? [])
function chooseFilterOrder(order: Order) {
  filterOrderId.value = order.id
  filterOrderNo.value = order.orderNo
  filterOrderKeyword.value = ''
  page.value = 1
}
function clearFilterOrder() {
  filterOrderId.value = ''
  filterOrderNo.value = ''
  page.value = 1
  if (route.query.orderId) {
    const query = { ...route.query }
    delete query.orderId
    void router.replace({ query })
  }
}

// ---------- 登记表单 ----------
const form = ref<{
  orderId: string
  type: OrderAdjustmentType
  amount: number
  reason: string
}>({
  orderId: filterOrderId.value,
  type: 'REFUND',
  amount: 0,
  reason: '',
})
const selectedOrder = ref<Order | null>(null)
const returnQty = ref<Record<string, number>>({})
const formError = ref('')
const submitting = ref(false)

async function loadSelectedOrder(id: string) {
  if (!id) {
    selectedOrder.value = null
    returnQty.value = {}
    return
  }
  try {
    const order = await orderApi.detail(id)
    selectedOrder.value = order
    if (id === filterOrderId.value) filterOrderNo.value = order.orderNo
    returnQty.value = {}
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '加载订单失败'
  }
}

watch(
  () => form.value.orderId,
  (id) => {
    returnQty.value = {}
    void loadSelectedOrder(id)
  },
  { immediate: true },
)

watch(
  () => route.query.orderId,
  (value) => {
    if (typeof value === 'string' && value) {
      form.value.orderId = value
      filterOrderId.value = value
    }
  },
)

function chooseOrder(order: Order) {
  form.value.orderId = order.id
  selectedOrder.value = order
  orderKeyword.value = ''
}

function setReturnQty(itemId: string, value: number, max: number) {
  returnQty.value[itemId] = Math.max(0, Math.min(max, value))
}

async function submit() {
  formError.value = ''
  if (!form.value.orderId) {
    formError.value = '请先选择订单'
    return
  }
  if (form.value.reason.trim().length < 2) {
    formError.value = '请填写至少 2 个字的原因'
    return
  }

  let payload: CreateOrderAdjustmentInput
  if (form.value.type === 'RETURN_ITEM') {
    const items = (selectedOrder.value?.items ?? [])
      .filter((item) => (returnQty.value[item.id] ?? 0) > 0)
      .map((item) => ({ orderItemId: item.id, quantity: returnQty.value[item.id]! }))
    if (items.length === 0) {
      formError.value = '请填写退菜数量'
      return
    }
    payload = {
      orderId: form.value.orderId,
      type: 'RETURN_ITEM',
      reason: form.value.reason.trim(),
      items,
    }
  } else {
    if (!(form.value.amount > 0)) {
      formError.value = '金额须大于 0'
      return
    }
    payload = {
      orderId: form.value.orderId,
      type: form.value.type,
      amount: form.value.amount,
      reason: form.value.reason.trim(),
    }
  }

  submitting.value = true
  try {
    await adjustmentApi.create(payload)
    toast.success('售后调整已登记')
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['order-adjustments'] }),
      queryClient.invalidateQueries({ queryKey: ['orders'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-report'] }),
    ])
    form.value.amount = 0
    form.value.reason = ''
    returnQty.value = {}
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '登记失败'
  } finally {
    submitting.value = false
  }
}

const money = (n: number) => `¥${n.toFixed(2)}`
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">售后调整</h2>
        <p class="text-xs text-muted-foreground">
          登记退款、退菜与折扣。退菜金额按订单行快照计算；调整按登记时间计入销售报表净额。
        </p>
      </div>
      <Button variant="outline" size="sm" :disabled="isFetching" @click="refetch()">
        {{ isFetching ? '刷新中…' : '刷新' }}
      </Button>
    </div>

    <Card>
      <CardHeader class="pb-2"><CardTitle class="text-sm">登记调整</CardTitle></CardHeader>
      <CardContent class="space-y-3">
        <div class="flex flex-wrap items-end gap-3 text-sm">
          <label class="flex min-w-[280px] flex-col gap-1">
            <span class="text-xs text-muted-foreground">查找订单（单号 / 桌号）</span>
            <input v-model="orderKeyword" class="h-9 rounded-md border bg-background px-3" placeholder="输入后选择订单" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-xs text-muted-foreground">调整类型</span>
            <select v-model="form.type" class="h-9 rounded-md border bg-background px-2">
              <option v-for="(label, value) in ORDER_ADJUSTMENT_TYPE_LABELS" :key="value" :value="value">{{ label }}</option>
            </select>
          </label>
          <label v-if="form.type !== 'RETURN_ITEM'" class="flex flex-col gap-1">
            <span class="text-xs text-muted-foreground">金额</span>
            <input v-model.number="form.amount" type="number" min="0" step="0.01" class="h-9 w-32 rounded-md border bg-background px-3" />
          </label>
          <label class="flex min-w-[260px] flex-1 flex-col gap-1">
            <span class="text-xs text-muted-foreground">原因</span>
            <input v-model="form.reason" class="h-9 rounded-md border bg-background px-3" placeholder="必填，至少 2 个字" />
          </label>
          <Button size="sm" :disabled="submitting" @click="submit">{{ submitting ? '提交中…' : '登记' }}</Button>
        </div>

        <div v-if="orderOptions.length" class="rounded-md border">
          <button
            v-for="order in orderOptions"
            :key="order.id"
            class="flex w-full items-center justify-between border-b px-3 py-2 text-left text-xs last:border-b-0 hover:bg-muted/50"
            @click="chooseOrder(order)"
          >
            <span class="font-mono">{{ order.orderNo }}</span>
            <span class="text-muted-foreground">{{ storeName(order.storeId) }} · {{ ORDER_STATUS_LABELS[order.status] }} · {{ money(order.totalAmount) }}</span>
          </button>
        </div>

        <div v-if="selectedOrder" class="rounded-md border bg-muted/20 p-3 text-sm">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-medium">已选订单：{{ selectedOrder.orderNo }}</span>
            <span class="text-xs text-muted-foreground">
              {{ storeName(selectedOrder.storeId) }} · {{ ORDER_STATUS_LABELS[selectedOrder.status] }} · 订单金额 {{ money(selectedOrder.totalAmount) }}
            </span>
          </div>

          <div v-if="form.type === 'RETURN_ITEM'" class="mt-3 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>商品（快照）</TableHead>
                  <TableHead class="text-right">可退数量</TableHead>
                  <TableHead class="text-right">行金额</TableHead>
                  <TableHead class="text-right">本次退</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="item in selectedOrder.items ?? []" :key="item.id">
                  <TableCell>{{ item.goodsName }}<span v-if="item.skuName" class="text-xs text-muted-foreground"> · {{ item.skuName }}</span></TableCell>
                  <TableCell class="text-right">{{ item.quantity }}</TableCell>
                  <TableCell class="text-right">{{ money(item.lineAmount) }}</TableCell>
                  <TableCell class="text-right">
                    <input
                      type="number" min="0" :max="item.quantity" step="1"
                      :value="returnQty[item.id] ?? 0"
                      class="h-8 w-20 rounded-md border bg-background px-2"
                      @input="setReturnQty(item.id, Number(($event.target as HTMLInputElement).value), item.quantity)"
                    />
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>

        <p v-if="formError" class="text-xs text-destructive">{{ formError }}</p>
      </CardContent>
    </Card>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <select v-model="filterType" class="h-9 rounded-md border bg-background px-2" aria-label="调整类型筛选">
        <option value="">全部类型</option>
        <option v-for="(label, value) in ORDER_ADJUSTMENT_TYPE_LABELS" :key="value" :value="value">{{ label }}</option>
      </select>
      <div class="relative">
        <input
          v-model="filterOrderKeyword"
          class="h-9 w-72 rounded-md border bg-background px-3"
          placeholder="按订单号 / 桌号筛选售后记录"
          aria-label="按订单筛选售后记录"
        />
        <div
          v-if="filterOrderOptions.length"
          class="absolute z-20 mt-1 max-h-64 w-96 overflow-y-auto rounded-md border bg-card shadow-lg"
        >
          <button
            v-for="order in filterOrderOptions"
            :key="order.id"
            type="button"
            class="flex w-full items-center justify-between border-b px-3 py-2 text-left text-xs last:border-b-0 hover:bg-muted/50"
            @click="chooseFilterOrder(order)"
          >
            <span class="font-mono">{{ order.orderNo }}</span>
            <span class="text-muted-foreground">{{ storeName(order.storeId) }} · {{ ORDER_STATUS_LABELS[order.status] }} · {{ money(order.totalAmount) }}</span>
          </button>
        </div>
      </div>
      <span
        v-if="filterOrderId"
        class="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-1 text-xs"
      >
        仅看订单 {{ filterOrderNo || filterOrderId.slice(0, 8) }}
        <button
          type="button"
          class="text-muted-foreground hover:text-destructive"
          aria-label="清除订单筛选"
          @click="clearFilterOrder"
        >×</button>
      </span>
      <Button v-if="filterOrderKeyword" size="sm" variant="outline" @click="filterOrderKeyword = ''">清空关键字</Button>
    </div>

    <Card>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>订单号</TableHead>
              <TableHead>门店</TableHead>
              <TableHead>类型</TableHead>
              <TableHead class="text-right">金额</TableHead>
              <TableHead>原因</TableHead>
              <TableHead>操作人</TableHead>
              <TableHead>登记时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-if="isPending"><TableCell colspan="7" class="text-center text-muted-foreground">加载中…</TableCell></TableRow>
            <TableRow v-else-if="isError">
              <TableCell colspan="7" class="text-center text-destructive">
                加载失败
                <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
              </TableCell>
            </TableRow>
            <TableRow v-else-if="rows.length === 0"><TableCell colspan="7" class="text-center text-muted-foreground">暂无售后调整</TableCell></TableRow>
            <TableRow v-for="row in rows" :key="row.id">
              <TableCell class="font-mono text-xs">{{ row.orderNo ?? row.orderId.slice(0, 8) }}</TableCell>
              <TableCell>{{ storeName(row.storeId) }}</TableCell>
              <TableCell>{{ ORDER_ADJUSTMENT_TYPE_LABELS[row.type] }}</TableCell>
              <TableCell class="text-right font-medium">{{ money(row.amount) }}</TableCell>
              <TableCell class="max-w-[260px] truncate">{{ row.reason }}</TableCell>
              <TableCell>{{ row.operatorName }}</TableCell>
              <TableCell class="text-xs text-muted-foreground">{{ formatBeijingDateTime(row.createdAt) }}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <div class="flex items-center justify-end gap-3 text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
      <Button size="sm" variant="outline" :disabled="page <= 1" @click="page -= 1">上一页</Button>
      <Button size="sm" variant="outline" :disabled="page * 20 >= total" @click="page += 1">下一页</Button>
    </div>
  </section>
</template>
