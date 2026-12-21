<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { backToMenu } from '@/shared/navigation'
import { useQueryClient } from '@tanstack/vue-query'
import {
  consumerErrorMessage,
  consumerQueryKeys,
  countConsumerOrderStatuses,
  customerOrderStatusLabel,
  formatMoney,
  orderPaymentHint,
  orderTimingNotice,
  sessionStatusLabel,
} from '@restaurant/consumer-core'
import { ORDER_ADJUSTMENT_TYPE_LABELS, PAYMENT_METHOD_LABELS } from '@restaurant/shared/constants'
import type { ConsumerOrder, OrderAdjustmentType, PaymentMethod } from '@restaurant/shared'
import { consumerApi, track } from '@/shared/api'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { useConsumerQueries } from '@/modules/session/useSession'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const sessionId = String(route.params.sessionId ?? '')
const { token, session, sessionQuery } = useConsumerQueries(sessionId)

const orders = computed<ConsumerOrder[]>(() => session.value?.orders ?? [])
const statusCounts = computed(() => countConsumerOrderStatuses(orders.value))
const payNotice = computed(() =>
  session.value && session.value.totals.unpaidAmount > 0
    ? orderTimingNotice(session.value.settings.orderTiming)
    : null,
)

const isSubmitted = computed(() => route.query.submitted === '1')
const refreshing = ref(false)
const callingStaff = ref(false)
let callStaffInFlight = false

const statusStyle: Record<string, string> = {
  CREATED: 'bg-amber-50 text-amber-700',
  PAID: 'bg-sky-50 text-sky-700',
  PREPARING: 'bg-violet-50 text-violet-700',
  COMPLETED: 'bg-emerald-50 text-emerald-700',
  CANCELLED: 'bg-gray-100 text-gray-500',
}

function timeText(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function adjustmentLabel(type: string): string {
  return ORDER_ADJUSTMENT_TYPE_LABELS[type as OrderAdjustmentType] ?? type
}

function paymentLabel(method: string | null): string {
  return method ? (PAYMENT_METHOD_LABELS[method as PaymentMethod] ?? method) : ''
}

function goMenu(): void {
  backToMenu(router, sessionId)
}

function goInfo(): void {
  void router.push(`/s/${sessionId}/info`)
}

async function callStaff(): Promise<void> {
  if (callStaffInFlight || !token.value || !sessionId) return
  callStaffInFlight = true
  callingStaff.value = true
  try {
    const result = await consumerApi.callStaff(token.value, {})
    toast(result.deduped ? '已提醒过服务员，请稍候' : '已通知服务员，请稍候', 'success')
    track('call_staff', { deduped: result.deduped }, token.value)
  } catch (err) {
    toast(consumerErrorMessage(undefined, err instanceof Error ? err.message : undefined), 'error')
  } finally {
    callStaffInFlight = false
    callingStaff.value = false
  }
}

async function refresh(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) })
    await sessionQuery.refetch()
  } finally {
    refreshing.value = false
  }
}

onMounted(() => {
  if (!isSubmitted.value) return
  void (async () => {
    await sessionQuery.refetch()
    // 下单成功参数只用于首次提醒，去掉后刷新页面不会重复进入该分支
    if (route.query.submitted) await router.replace({ path: route.path })
  })()
})
</script>

<template>
  <div class="min-h-[100dvh] pb-32">
    <header class="glass-header sticky top-0 z-20 flex items-center justify-between px-4 py-3 safe-top">
      <div class="flex items-center gap-3">
        <button
          class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
          aria-label="返回菜单"
          @click="goMenu"
        >
          <AppIcon name="arrow-left" :size="19" />
        </button>
        <h1 class="text-[16px] font-semibold">本桌订单</h1>
      </div>
      <div class="flex items-center gap-2">
        <button
          class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
          aria-label="刷新订单"
          :disabled="refreshing"
          @click="refresh"
        >
          <AppIcon name="refresh" :size="17" :class="{ 'animate-spin': refreshing }" />
        </button>
        <button
          class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
          aria-label="门店信息"
          @click="goInfo"
        >
          <AppIcon name="info" :size="18" />
        </button>
      </div>
    </header>

    <div v-if="!session" class="px-4 pt-4">
      <div class="skeleton h-32 rounded-3xl" />
      <div class="skeleton mt-3 h-44 rounded-3xl" />
    </div>

    <template v-else>
      <!-- 汇总卡片 -->
      <section class="px-4 pt-4">
        <div
          class="relative overflow-hidden rounded-[26px] p-5"
          style="background: linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))"
        >
          <div class="absolute -right-8 -top-8 h-28 w-28 rounded-full bg-white/35" />
          <div class="relative">
            <div class="flex items-center justify-between">
              <span class="text-[12px] font-medium opacity-70">
                {{ session.tableName }} 桌 · {{ session.partySize }} 人
              </span>
              <span class="rounded-full bg-white/60 px-2.5 py-0.5 text-[11px] font-semibold">
                {{ sessionStatusLabel(session.status) }}
              </span>
            </div>
            <p class="mt-3 text-[12px] opacity-70">本桌合计（净额）</p>
            <p class="mt-0.5 text-[32px] font-bold leading-tight tracking-tight">
              {{ formatMoney(session.totals.netAmount) }}
            </p>
            <div class="mt-3 flex gap-4 text-[12.5px]">
              <span>已付 <b>{{ formatMoney(session.totals.paidAmount) }}</b></span>
              <span>待付 <b>{{ formatMoney(session.totals.unpaidAmount) }}</b></span>
              <span v-if="session.totals.adjustmentAmount > 0">
                优惠/退款 <b>-{{ formatMoney(session.totals.adjustmentAmount) }}</b>
              </span>
            </div>
          </div>
        </div>

        <div
          v-if="payNotice"
          class="mt-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber-800"
        >
          <AppIcon name="clock" :size="16" class="mt-0.5 shrink-0" />
          <span>{{ payNotice }}</span>
        </div>

        <div class="mt-3 grid grid-cols-3 gap-2.5">
          <div class="card px-3 py-3 text-center">
            <p class="text-[19px] font-bold">{{ orders.length }}</p>
            <p class="mt-0.5 text-[11px] text-[var(--c-muted)]">已下单轮次</p>
          </div>
          <div class="card px-3 py-3 text-center">
            <p class="text-[19px] font-bold">{{ statusCounts.preparing + statusCounts.active }}</p>
            <p class="mt-0.5 text-[11px] text-[var(--c-muted)]">待制作 / 制作中</p>
          </div>
          <div class="card px-3 py-3 text-center">
            <p class="text-[19px] font-bold">{{ statusCounts.done }}</p>
            <p class="mt-0.5 text-[11px] text-[var(--c-muted)]">已完成</p>
          </div>
        </div>
      </section>

      <!-- 订单轮次 -->
      <section class="mt-5 px-4">
        <h2 class="mb-3 px-1 text-[16px] font-bold">订单明细</h2>

        <div v-if="orders.length === 0" class="card flex flex-col items-center px-6 py-12 text-center">
          <div class="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
            <AppIcon name="receipt" :size="26" />
          </div>
          <p class="mt-3 text-[15px] font-semibold">还没有下单</p>
          <p class="mt-1 text-[13px] text-[var(--c-muted)]">选好菜品并提交后，订单会显示在这里</p>
          <button
            class="press mt-5 rounded-full bg-[var(--c-primary)] px-6 py-2.5 text-[14px] font-semibold text-[var(--c-on-primary)]"
            @click="goMenu"
          >
            去点菜
          </button>
        </div>

        <div v-else class="space-y-3">
          <article
            v-for="order in [...orders].reverse()"
            :key="order.orderId"
            class="card overflow-hidden"
            :class="{ 'opacity-75': order.status === 'CANCELLED' }"
          >
            <div class="flex items-center justify-between border-b border-[var(--c-border)] px-4 py-3">
              <div class="flex items-center gap-2">
                <span class="text-[14px] font-bold">第 {{ order.roundNo }} 轮</span>
                <span
                  v-if="order.isAddOn"
                  class="rounded-full bg-[var(--c-primary-weak)] px-2 py-0.5 text-[10px] font-medium text-[var(--c-primary)]"
                >
                  加菜
                </span>
                <span class="text-[11.5px] text-[var(--c-muted)]">{{ timeText(order.createdAt) }}</span>
              </div>
              <span
                class="rounded-full px-2.5 py-1 text-[11px] font-semibold"
                :class="statusStyle[order.status] ?? 'bg-gray-100 text-gray-600'"
              >
                {{ customerOrderStatusLabel(order, session.settings.orderTiming) }}
              </span>
            </div>

            <div class="space-y-2.5 px-4 py-3">
              <div v-for="item in order.items" :key="item.id" class="flex items-start justify-between gap-3">
                <div class="min-w-0 flex-1">
                  <p class="text-[14px] font-medium" :class="{ 'line-through opacity-50': item.effectiveQuantity === 0 }">
                    {{ item.goodsName }}
                  </p>
                  <p v-if="item.skuName || item.optionNames.length" class="mt-0.5 text-[11.5px] text-[var(--c-muted)]">
                    {{ [item.skuName, ...item.optionNames].filter(Boolean).join(' / ') }}
                  </p>
                  <p v-if="item.remark" class="mt-0.5 text-[11.5px] text-[var(--c-muted)]">备注：{{ item.remark }}</p>
                  <p v-if="item.voidedQuantity > 0" class="mt-0.5 inline-block rounded bg-red-50 px-1.5 py-0.5 text-[10.5px] text-red-600">
                    {{ item.effectiveQuantity === 0 ? '已退整行' : `已退 ${item.voidedQuantity} 份` }}
                  </p>
                </div>
                <div class="shrink-0 text-right">
                  <p class="text-[13.5px] font-semibold">
                    {{ item.effectiveQuantity > 0 ? formatMoney(item.effectiveAmount) : '¥0.00' }}
                  </p>
                  <p class="mt-0.5 text-[11px] text-[var(--c-muted)]">
                    {{ item.effectiveQuantity > 0 ? `×${item.effectiveQuantity}` : '已退' }}
                  </p>
                </div>
              </div>

              <template v-if="order.adjustments.length > 0">
                <div class="h-px bg-[var(--c-border)]" />
                <div v-for="(adj, idx) in order.adjustments" :key="idx" class="flex items-center justify-between text-[12px] text-red-600">
                  <span>{{ adjustmentLabel(adj.type) }}</span>
                  <span>-{{ formatMoney(adj.amount) }}</span>
                </div>
              </template>
            </div>

            <div
              v-if="orderPaymentHint(order, session.settings.orderTiming)"
              class="flex items-center gap-1.5 border-t border-amber-100 bg-amber-50 px-4 py-2 text-[12px] font-medium text-amber-800"
            >
              <AppIcon name="clock" :size="14" class="shrink-0" />
              <span>{{ orderPaymentHint(order, session.settings.orderTiming) }}</span>
            </div>

            <div class="flex items-center justify-between border-t border-[var(--c-border)] bg-[var(--c-surface-2)]/50 px-4 py-2.5 text-[12px]">
              <span class="min-w-0 flex-1 pr-2 text-[var(--c-muted)]">
                <span class="block truncate">订单号 {{ order.orderNo.slice(-12) }}</span>
                <span v-if="order.remark" class="mt-0.5 block truncate">备注：{{ order.remark }}</span>
              </span>
              <span class="shrink-0 text-right">
                <template v-if="order.status === 'CANCELLED'">
                  <span class="text-[var(--c-muted)]">已取消</span>
                </template>
                <template v-else-if="order.paidAmount > 0 && order.unpaidAmount <= 0">
                  <span class="font-semibold">{{ formatMoney(order.netAmount) }}</span>
                  <span class="ml-1 text-[var(--c-muted)]">
                    已付{{ order.paymentMethod ? ` · ${paymentLabel(order.paymentMethod)}` : '' }}
                  </span>
                </template>
                <template v-else>
                  <span class="font-semibold">{{ formatMoney(order.netAmount) }}</span>
                  <span class="ml-1 text-amber-600">
                    {{ orderPaymentHint(order, session.settings.orderTiming) ? '待前台付款' : '待收款' }}
                  </span>
                </template>
              </span>
            </div>
          </article>
        </div>

        <div class="mt-4 flex items-start gap-3 rounded-2xl bg-[var(--c-surface-2)] px-4 py-3 text-[12px] leading-relaxed text-[var(--c-muted)]">
          <AppIcon name="info" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">请以门店结账为准：用餐结束后请联系服务员收款；如需退菜、修改订单或帮助，可呼叫服务员。</span>
          <button
            class="press shrink-0 self-center rounded-full bg-[var(--c-surface)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--c-primary)] shadow-sm disabled:opacity-50"
            :disabled="callingStaff"
            @click="callStaff"
          >
            {{ callingStaff ? '呼叫中…' : '呼叫服务员' }}
          </button>
        </div>
      </section>
    </template>

    <!-- 底部操作 -->
    <div
      v-if="session"
      class="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 glass-header px-4 pt-3 safe-bottom"
    >
      <div class="flex gap-2.5">
        <button
          class="press flex h-[50px] shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--c-surface)] px-4 text-[13px] font-semibold text-[var(--c-primary)] shadow-sm ring-1 ring-black/5 disabled:opacity-50"
          :disabled="callingStaff"
          @click="callStaff"
        >
          <AppIcon name="phone" :size="16" />
          {{ callingStaff ? '呼叫中…' : '呼叫服务员' }}
        </button>
        <button
          v-if="session.status === 'OPEN' && session.settings.acceptingOrders"
          class="press flex h-[50px] flex-1 items-center justify-center gap-2 rounded-full bg-[var(--c-primary)] text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg"
          @click="goMenu"
        >
          <AppIcon name="plus" :size="18" />
          继续加菜
        </button>
        <button
          v-else
          class="press flex h-[50px] flex-1 items-center justify-center gap-2 rounded-full bg-[var(--c-surface-2)] text-[14px] font-semibold text-[var(--c-muted)] disabled:opacity-60"
          :disabled="refreshing"
          @click="refresh"
        >
          <AppIcon name="refresh" :size="17" :class="{ 'animate-spin': refreshing }" />
          {{ session.status === 'SETTLED' ? '已结账待清台' : session.status === 'OPEN' ? '暂停接单中' : '本次用餐已结束' }}
        </button>
      </div>
    </div>
  </div>
</template>
