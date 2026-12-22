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
import { useGuestStore } from '@/stores/guest'
import { useConsumerQueries } from '@/modules/session/useSession'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const guest = useGuestStore()
/** 代客点单（App 选桌换票进入）：不显示「呼叫服务员」，结账文案改成门店口径 */
const staffMode = computed(() => guest.staff)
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
  CREATED: 'status-created',
  PAID: 'status-paid',
  PREPARING: 'status-preparing',
  COMPLETED: 'status-completed',
  CANCELLED: 'status-cancelled',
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
    <header class="glass-header session-subheader sticky top-0 z-20 flex items-center justify-between px-4 py-3 safe-top">
      <div class="flex items-center gap-3">
        <button class="press hit-area icon-btn h-9 w-9" aria-label="返回菜单" @click="goMenu">
          <AppIcon name="arrow-left" :size="17" />
        </button>
        <div>
          <p class="eyebrow">Table Bill</p>
          <h1 class="type-serif mt-1 text-[18px] leading-none">本桌订单</h1>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <button
          class="press hit-area icon-btn h-9 w-9"
          aria-label="刷新订单"
          :disabled="refreshing"
          @click="refresh"
        >
          <AppIcon name="refresh" :size="16" :class="{ 'animate-spin': refreshing }" />
        </button>
        <button class="press hit-area icon-btn h-9 w-9" aria-label="门店信息" @click="goInfo">
          <AppIcon name="info" :size="16" />
        </button>
      </div>
    </header>

    <div v-if="!session" class="page-frame pt-4">
      <div class="skeleton h-40 rounded-3xl" />
      <div class="skeleton mt-3 h-44 rounded-2xl" />
    </div>

    <template v-else>
      <div class="page-frame">
      <!-- 汇总账单卡 -->
      <section class="pt-4">
        <div class="orders-summary-grid">
        <div class="hero-panel p-5">
          <span class="hero-watermark" style="right: 10px; bottom: -26px; font-size: 118px" aria-hidden="true">账</span>
          <div class="relative">
            <div class="flex items-center justify-between gap-3">
              <span class="text-[11px] font-medium tracking-[0.14em] text-[var(--c-on-primary)]/70">
                {{ session.tableName }} 桌 · {{ session.partySize }} 人
              </span>
              <span class="rounded-full border border-[var(--c-on-primary)]/30 px-2.5 py-1 text-[11px] font-medium tracking-[0.06em] text-[var(--c-on-primary)]">
                {{ sessionStatusLabel(session.status) }}
              </span>
            </div>
            <p class="mt-5 text-[11px] tracking-[0.12em] text-[var(--c-on-primary)]/62">本桌合计（净额）</p>
            <p class="type-serif mt-2 text-[28px] font-medium leading-none tracking-[0.01em]">
              {{ formatMoney(session.totals.netAmount) }}
            </p>
            <div class="mt-5 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-[var(--c-on-primary)]/16 pt-3.5 text-[12px] tracking-[0.02em] text-[var(--c-on-primary)]/72">
              <span>已付 <b class="font-semibold text-[var(--c-on-primary)]">{{ formatMoney(session.totals.paidAmount) }}</b></span>
              <span>待付 <b class="font-semibold text-[var(--c-on-primary)]">{{ formatMoney(session.totals.unpaidAmount) }}</b></span>
              <span v-if="session.totals.adjustmentAmount > 0">
                优惠/退款 <b class="font-semibold text-[var(--c-on-primary)]">-{{ formatMoney(session.totals.adjustmentAmount) }}</b>
              </span>
            </div>
          </div>
        </div>

        <div class="card orders-stats grid grid-cols-3 divide-x divide-[var(--c-border)]">
          <div class="px-2 py-4 text-center">
            <p class="type-serif text-[22px] font-semibold leading-none">{{ orders.length }}</p>
            <p class="mt-2 text-[11px] tracking-[0.05em] text-[var(--c-muted)]">已下单轮次</p>
          </div>
          <div class="px-2 py-4 text-center">
            <p class="type-serif text-[22px] font-semibold leading-none">{{ statusCounts.preparing + statusCounts.active }}</p>
            <p class="mt-2 text-[11px] tracking-[0.05em] text-[var(--c-muted)]">待制作 / 制作中</p>
          </div>
          <div class="px-2 py-4 text-center">
            <p class="type-serif text-[22px] font-semibold leading-none">{{ statusCounts.done }}</p>
            <p class="mt-2 text-[11px] tracking-[0.05em] text-[var(--c-muted)]">已完成</p>
          </div>
        </div>
        </div>

        <div v-if="payNotice" class="notice notice-warn mt-3">
          <AppIcon name="clock" :size="15" class="mt-0.5 shrink-0" />
          <span>{{ payNotice }}</span>
        </div>
      </section>

      <!-- 订单轮次 -->
      <section class="mt-6">
        <div class="mb-3.5 flex items-end justify-between px-1">
          <div>
            <p class="eyebrow">Order Rounds</p>
            <h2 class="type-serif mt-2 text-[20px] leading-none">订单明细</h2>
          </div>
          <span v-if="orders.length > 0" class="text-[11px] tracking-[0.1em] text-[var(--c-muted)]">
            共 {{ orders.length }} 轮
          </span>
        </div>

        <div v-if="orders.length === 0" class="card flex flex-col items-center px-6 py-12 text-center">
          <div class="flex h-14 w-14 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-muted)]">
            <AppIcon name="receipt" :size="24" />
          </div>
          <p class="type-serif mt-4 text-[16px] font-semibold">还没有下单</p>
          <p class="mt-1.5 text-[12px] text-[var(--c-muted)]">选好菜品并提交后，订单会显示在这里</p>
          <button class="btn-primary mt-5 max-w-[160px]" @click="goMenu">去点菜</button>
        </div>

        <div v-else class="orders-rounds">
          <article
            v-for="order in [...orders].reverse()"
            :key="order.orderId"
            class="card flex flex-col overflow-hidden"
            :class="{ 'opacity-70': order.status === 'CANCELLED' }"
          >
            <div class="flex items-center justify-between border-b border-[var(--c-border)] px-4 py-3.5">
              <div class="flex min-w-0 items-center gap-2">
                <span class="type-serif text-[15px] font-semibold tracking-[0.04em]">第 {{ order.roundNo }} 轮</span>
                <span
                  v-if="order.isAddOn"
                  class="rounded border border-[var(--c-accent)]/45 px-1.5 py-0.5 text-[10px] font-medium tracking-[0.04em] text-[var(--c-accent)]"
                >
                  加菜
                </span>
                <span class="text-[11px] tracking-[0.03em] text-[var(--c-muted)]">{{ timeText(order.createdAt) }}</span>
              </div>
              <span :class="['status-chip', statusStyle[order.status] ?? 'status-cancelled']">
                {{ customerOrderStatusLabel(order, session.settings.orderTiming) }}
              </span>
            </div>

            <div class="flex-1 space-y-3 px-4 py-4">
              <div v-for="item in order.items" :key="item.id" class="flex items-start justify-between gap-3">
                <div class="min-w-0 flex-1">
                  <p class="text-[14px] font-medium" :class="{ 'line-through opacity-50': item.effectiveQuantity === 0 }">
                    {{ item.goodsName }}
                  </p>
                  <p v-if="item.skuName || item.optionNames.length" class="mt-1 text-[11px] leading-relaxed text-[var(--c-muted)]">
                    {{ [item.skuName, ...item.optionNames].filter(Boolean).join(' / ') }}
                  </p>
                  <p v-if="item.remark" class="mt-0.5 text-[11px] text-[var(--c-muted)]">备注：{{ item.remark }}</p>
                  <p v-if="item.voidedQuantity > 0" class="mt-1 inline-block rounded border border-[#e6bcb2] bg-[#f9e8e3] px-1.5 py-0.5 text-[10px] text-[#7c2b20]">
                    {{ item.effectiveQuantity === 0 ? '已退整行' : `已退 ${item.voidedQuantity} 份` }}
                  </p>
                </div>
                <div class="shrink-0 text-right">
                  <p class="text-[13px] font-medium text-[var(--c-text)]/80">
                    {{ item.effectiveQuantity > 0 ? formatMoney(item.effectiveAmount) : '¥0.00' }}
                  </p>
                  <p class="mt-1 text-[11px] text-[var(--c-muted)]">
                    {{ item.effectiveQuantity > 0 ? `×${item.effectiveQuantity}` : '已退' }}
                  </p>
                </div>
              </div>

              <template v-if="order.adjustments.length > 0">
                <div class="h-px bg-[var(--c-border)]" />
                <div v-for="(adj, idx) in order.adjustments" :key="idx" class="flex items-center justify-between text-[11px] text-[#8a3328]">
                  <span>{{ adjustmentLabel(adj.type) }}</span>
                  <span>-{{ formatMoney(adj.amount) }}</span>
                </div>
              </template>
            </div>

            <div
              v-if="orderPaymentHint(order, session.settings.orderTiming)"
              class="flex items-center gap-1.5 border-t border-[#e4d2af] bg-[#f7efdd]/75 px-4 py-2 text-[11px] font-medium text-[#6b4e1c]"
            >
              <AppIcon name="clock" :size="13" class="shrink-0" />
              <span>{{ orderPaymentHint(order, session.settings.orderTiming) }}</span>
            </div>

            <div class="flex items-center justify-between border-t border-[var(--c-border)] bg-[var(--c-surface-2)]/35 px-4 py-3 text-[11px]">
              <span class="min-w-0 flex-1 pr-2 text-[var(--c-muted)]">
                <span class="block truncate tracking-[0.03em]">订单号 {{ order.orderNo.slice(-12) }}</span>
                <span v-if="order.remark" class="mt-0.5 block truncate">备注：{{ order.remark }}</span>
              </span>
              <span class="shrink-0 text-right">
                <template v-if="order.status === 'CANCELLED'">
                  <span class="text-[var(--c-muted)]">已取消</span>
                </template>
                <template v-else-if="order.paidAmount > 0 && order.unpaidAmount <= 0">
                  <span class="text-[13px] font-medium text-[var(--c-text)]/80">{{ formatMoney(order.netAmount) }}</span>
                  <span class="ml-1 text-[var(--c-muted)]">
                    已付{{ order.paymentMethod ? ` · ${paymentLabel(order.paymentMethod)}` : '' }}
                  </span>
                </template>
                <template v-else>
                  <span class="text-[13px] font-medium text-[var(--c-text)]/80">{{ formatMoney(order.netAmount) }}</span>
                  <span class="ml-1 text-[var(--c-primary)]">
                    {{ orderPaymentHint(order, session.settings.orderTiming) && !staffMode ? '待前台付款' : '待收款' }}
                  </span>
                </template>
              </span>
            </div>
          </article>
        </div>

        <div class="mt-5 flex items-start gap-2.5 border-t border-[var(--c-border)] pt-3.5 text-[11px] leading-relaxed text-[var(--c-muted)]">
          <AppIcon name="info" :size="14" class="mt-0.5 shrink-0 text-[var(--c-accent)]" />
          <span v-if="staffMode" class="flex-1">
            请以门店结账为准：用餐结束后请回到 App「门店」页收款、结账；退菜、改单也在「门店」页桌卡里操作。
          </span>
          <span v-else class="flex-1">请以门店结账为准：用餐结束后请联系服务员收款；如需退菜、修改订单或帮助，可呼叫服务员。</span>
        </div>
      </section>
      </div>
    </template>

    <!-- 底部操作 -->
    <div
      v-if="session"
      class="bottom-bar consumer-bottom-bar"
    >
      <div :class="staffMode ? 'grid grid-cols-1' : 'grid grid-cols-[auto_1fr] gap-2.5'">
        <button
          v-if="!staffMode"
          class="press btn-secondary h-[50px] min-h-[50px] px-4 text-[13px] font-semibold text-[var(--c-primary)] disabled:opacity-50"
          :disabled="callingStaff"
          @click="callStaff"
        >
          <AppIcon name="phone" :size="15" />
          {{ callingStaff ? '呼叫中…' : '呼叫服务员' }}
        </button>
        <button
          v-if="session.status === 'OPEN' && session.settings.acceptingOrders"
          class="press btn-primary"
          @click="goMenu"
        >
          <AppIcon name="plus" :size="17" />
          继续加菜
        </button>
        <button
          v-else
          class="press btn-secondary h-[50px] min-h-[50px] bg-[var(--c-surface-2)] text-[13px] text-[var(--c-muted)] disabled:opacity-60"
          :disabled="refreshing"
          @click="refresh"
        >
          <AppIcon name="refresh" :size="16" :class="{ 'animate-spin': refreshing }" />
          {{ session.status === 'SETTLED' ? '已结账待清台' : session.status === 'OPEN' ? '暂停接单中' : '本次用餐已结束' }}
        </button>
      </div>
    </div>
  </div>
</template>
