<script setup lang="ts">
/**
 * 后厨大屏 KDS：Socket.IO 实时接单 + 状态流转（架构 §8.3/§9）。
 * - 新单/状态变更事件到达即刷新工单列表（<1s 感知）；
 * - 首次拉取保证开屏有数据；断线时启用 30 秒兜底轮询，连上即关；
 * - 读订单行快照（商品名/规格/口味/数量/备注），不 JOIN 实时主数据。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  ORDER_DINE_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  type KdsTicketEventPayload,
  type Order,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import { connectSocket, onKdsTicket, socketConnected, subscribeStore } from '@/api/socket'
import { kdsApi } from '../api/kds.api'

const queryClient = useQueryClient()

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const storeId = ref<string>('')
// 后厨员工通常只有一家在范围内；加载后自动选中第一家，开屏即用
watch(storeList, (list) => {
  if (!storeId.value && list.length > 0) storeId.value = list[0]!.id
}, { immediate: true })
const currentStore = computed(() => storeList.value.find((s) => s.id === storeId.value))

// 实时事件只通知"哪家门店有变动"，列表数据仍由统一的 query 拉取（单一数据源，避免两套状态）。
const liveSignal = ref(0)
const refreshTickets = () => {
  liveSignal.value += 1
  void queryClient.invalidateQueries({ queryKey: ['kds-tickets'] })
}

const { data: tickets, isPending, isError } = useQuery({
  queryKey: computed(() => ['kds-tickets', storeId.value, liveSignal.value]),
  queryFn: () => (storeId.value ? kdsApi.tickets({ storeId: storeId.value }) : Promise.resolve([])),
  // 断线兜底：仅在未连接时每 30 秒拉一次；实时连上后 refetchInterval 返回 false 关闭轮询。
  refetchInterval: () => (socketConnected.value ? false : 30_000),
  enabled: computed(() => !!storeId.value),
})
const list = computed<Order[]>(() => tickets.value ?? [])

// 连接实时通道：订阅当前门店；收到属于本店的事件才刷新。
connectSocket()
const unsubscribe = onKdsTicket({
  onNew: (p: KdsTicketEventPayload) => {
    if (p.storeId === storeId.value) {
      toast.info(`新单 · ${p.orderNo}`)
      refreshTickets()
    }
  },
  onChange: (p: KdsTicketEventPayload) => {
    if (p.storeId === storeId.value) refreshTickets()
  },
})
watch(storeId, (id) => { if (id) subscribeStore(id) }, { immediate: true })
onUnmounted(() => unsubscribe())

const now = ref(Date.now())
const timer = setInterval(() => { now.value = Date.now() }, 30_000)
onUnmounted(() => clearInterval(timer))
function waitMinutes(order: Order): number {
  const from = order.paidAt ?? order.createdAt
  return Math.max(0, Math.floor((now.value - new Date(from).getTime()) / 60_000))
}

async function changeStatus(order: Order, status: 'PREPARING' | 'COMPLETED') {
  try {
    await kdsApi.updateStatus(order.id, status)
    await queryClient.invalidateQueries({ queryKey: ['kds-tickets'] })
    toast.success(status === 'PREPARING' ? `已接单 · ${order.orderNo}` : `出餐完成 · ${order.orderNo}`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}
</script>

<template>
  <div class="min-h-screen bg-zinc-950 p-5 text-zinc-100">
    <header class="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
      <div>
        <h1 class="text-2xl font-bold tracking-wide">后厨大屏</h1>
        <p class="mt-0.5 text-xs text-zinc-500">已收款与制作中的工单 · 实时接单 · 读下单快照</p>
      </div>
      <div class="flex items-center gap-3 text-sm">
        <span
          class="rounded px-2 py-1 text-xs"
          :class="socketConnected ? 'bg-emerald-600/20 text-emerald-400' : 'bg-amber-600/20 text-amber-400'"
        >{{ socketConnected ? '实时在线' : '重连中…' }}</span>
        <select v-model="storeId" class="h-10 rounded-md border border-zinc-700 bg-zinc-900 px-3 text-sm">
          <option value="">选择门店</option>
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
        <span class="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-400">{{ currentStore?.name ?? '—' }}</span>
        <span class="text-xs text-zinc-500">待处理 {{ list.length }} 单</span>
      </div>
    </header>

    <p v-if="!storeId" class="py-24 text-center text-zinc-500">请先选择门店</p>
    <p v-else-if="isPending" class="py-24 text-center text-zinc-500">加载工单…</p>
    <p v-else-if="isError" class="py-24 text-center text-red-400">加载失败</p>
    <p v-else-if="list.length === 0" class="py-24 text-center text-zinc-600">暂无待制作工单</p>

    <div v-else class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      <article
        v-for="order in list"
        :key="order.id"
        class="flex flex-col overflow-hidden rounded-xl border bg-zinc-900"
        :class="order.status === 'PREPARING' ? 'border-amber-600' : 'border-zinc-700'"
      >
        <div class="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div>
            <div class="font-mono text-sm font-bold">{{ order.orderNo }}</div>
            <div class="mt-0.5 text-xs text-zinc-500">
              {{ ORDER_DINE_TYPE_LABELS[order.dineType] }}<template v-if="order.tableNo"> · {{ order.tableNo }}</template>
              · 等待 {{ waitMinutes(order) }} 分钟
            </div>
          </div>
          <span
            class="rounded px-2 py-1 text-xs"
            :class="order.status === 'PREPARING' ? 'bg-amber-600/20 text-amber-400' : 'bg-sky-600/20 text-sky-400'"
          >{{ ORDER_STATUS_LABELS[order.status] }}</span>
        </div>

        <div class="flex-1 divide-y divide-zinc-800/60 px-4 py-2">
          <div v-for="item in order.items" :key="item.id" class="py-2">
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-base font-semibold">{{ item.goodsName }}</span>
              <span class="shrink-0 text-sm text-amber-400">
                {{ item.pricingType === 'WEIGHTED' ? `${item.weight} ${item.unit}` : `× ${item.quantity}` }}
              </span>
            </div>
            <div v-if="item.skuName" class="mt-0.5 text-xs text-sky-300">规格：{{ item.skuName }}</div>
            <div v-if="item.modifiersSnapshot?.length" class="mt-0.5 text-xs text-violet-300">
              口味：{{ item.modifiersSnapshot.map((m) => m.optionName).join(' / ') }}
            </div>
            <div v-if="item.remark" class="mt-0.5 rounded bg-zinc-800 px-2 py-1 text-xs text-orange-300">
              备注：{{ item.remark }}
            </div>
          </div>
        </div>

        <div class="border-t border-zinc-800 p-3">
          <button
            v-if="order.status === 'PAID'"
            class="h-11 w-full rounded-md bg-sky-600 text-sm font-semibold text-white hover:bg-sky-500"
            @click="changeStatus(order, 'PREPARING')"
          >接单 · 开始制作</button>
          <button
            v-else-if="order.status === 'PREPARING'"
            class="h-11 w-full rounded-md bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-500"
            @click="changeStatus(order, 'COMPLETED')"
          >出餐完成</button>
        </div>
      </article>
    </div>
  </div>
</template>
