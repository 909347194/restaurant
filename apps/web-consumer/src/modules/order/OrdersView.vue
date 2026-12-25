<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { backToMenu } from '@/shared/navigation'
import {
  CONSUMER_CALL_UP_MESSAGE,
  callUpRequestClientMsgId,
  countConsumerOrderStatuses,
  customerOrderStatusLabel,
  formatMoney,
  heldOrdersOf,
  isCalledUpAwaitingKitchen,
  isHeldOrder,
  orderPaymentHint,
  orderTimingNotice,
  sessionStatusLabel,
} from '@restaurant/consumer-core'
import { ORDER_ADJUSTMENT_TYPE_LABELS, PAYMENT_METHOD_LABELS } from '@restaurant/shared/constants'
import type { ConsumerOrder, OrderAdjustmentType, PaymentMethod } from '@restaurant/shared'
import AppIcon from '@/shared/ui/AppIcon.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import { toast } from '@/shared/ui/toast'
import SessionServiceButton from '@/modules/session/SessionServiceButton.vue'
import { useGuestStore } from '@/stores/guest'
import { useGuestChatStore } from '@/stores/guest-chat'
import { useConsumerQueries } from '@/modules/session/useSession'

const route = useRoute()
const router = useRouter()
const guest = useGuestStore()
/** 代客点单（App 选桌换票进入）：不显示「呼叫服务员」，结账文案改成门店口径 */
const staffMode = computed(() => guest.staff)
const sessionId = String(route.params.sessionId ?? '')
const { token, session, sessionQuery } = useConsumerQueries(sessionId)
const chatStore = useGuestChatStore()
const calling = ref(false)
const callConfirmOpen = ref(false)
const serviceVisible = computed(() => {
  const status = session.value?.status
  return !staffMode.value && (status === 'OPEN' || status === 'SETTLED')
})

const orders = computed<ConsumerOrder[]>(() => session.value?.orders ?? [])
/** 稍后上菜中：后厨暂不制作，等待顾客通知服务员、员工确认后叫起 */
const heldOrders = computed(() => heldOrdersOf(orders.value))
const chatSnapshot = computed(() => chatStore.snapshot(sessionId))
/** 同一批等叫轮次共用固定 clientMsgId：刷新/换设备/同桌多人点击都能识别为同一条通知 */
const callKey = computed(() => (heldOrders.value.length > 0 ? callUpRequestClientMsgId(heldOrders.value) : ''))
const callBubble = computed(() =>
  callKey.value
    ? chatSnapshot.value.bubbles.find(
        (bubble) => bubble.clientMsgId === callKey.value && bubble.senderType === 'GUEST',
      )
    : undefined,
)
const callSent = computed(() => callBubble.value?.delivery === 'SENT')
const callQueued = computed(
  () => callBubble.value?.delivery === 'QUEUED' || callBubble.value?.delivery === 'SENDING',
)
const callFailed = computed(() => callBubble.value?.delivery === 'FAILED')
const chatReady = computed(
  () =>
    chatSnapshot.value.phase === 'ready' &&
    chatSnapshot.value.enabled === true &&
    !chatSnapshot.value.closed,
)
const chatPreparing = computed(
  () =>
    chatSnapshot.value.phase === 'idle' ||
    chatSnapshot.value.phase === 'loading' ||
    (chatSnapshot.value.phase === 'ready' && chatSnapshot.value.enabled === null),
)
const canRequestCall = computed(
  () =>
    !staffMode.value &&
    session.value?.status === 'OPEN' &&
    heldOrders.value.length > 0 &&
    chatReady.value &&
    !callSent.value &&
    !callQueued.value,
)

/** 通知服务员开始上菜：只发一条固定消息，由员工在门店端确认叫起后才开始制作 */
async function requestCall(): Promise<void> {
  if (calling.value || !canRequestCall.value) return
  if (!token.value) {
    toast('登录状态已失效，请重新扫码', 'error')
    return
  }
  const key = callKey.value
  if (!key) return
  calling.value = true
  try {
    const controller = chatStore.ensure(sessionId, () => token.value)
    const outcome = await controller.sendText(CONSUMER_CALL_UP_MESSAGE, { clientMsgId: key })
    if (outcome === 'SENT' || outcome === 'QUEUED') {
      callConfirmOpen.value = false
      toast(
        outcome === 'SENT' ? '已通知服务员，确认后开始制作' : '当前离线，联网后会自动通知服务员',
        'success',
      )
    } else {
      toast('通知没有发出去，请稍后重试或直接告知服务员', 'error')
    }
  } finally {
    calling.value = false
  }
}

const statusCounts = computed(() => countConsumerOrderStatuses(orders.value))
/** 等叫中的轮次不计入「待制作 / 制作中」，避免与实际后厨进度不符 */
const activeMakingCount = computed(() =>
  Math.max(0, statusCounts.value.preparing + statusCounts.value.active - heldOrders.value.length),
)
const payNotice = computed(() =>
  session.value && session.value.totals.unpaidAmount > 0
    ? orderTimingNotice(session.value.settings.orderTiming)
    : null,
)

const isSubmitted = computed(() => route.query.submitted === '1')
/** 是否可以继续加菜：仅进行中且门店未暂停接单 */
const canAddMore = computed(
  () => session.value?.status === 'OPEN' && session.value.settings.acceptingOrders,
)

const statusStyle: Record<string, string> = {
  CREATED: 'status-created',
  PAID: 'status-paid',
  PREPARING: 'status-preparing',
  COMPLETED: 'status-completed',
  CANCELLED: 'status-cancelled',
}

function orderStatusClass(order: ConsumerOrder): string {
  if (isHeldOrder(order)) return 'status-held'
  if (isCalledUpAwaitingKitchen(order)) return 'status-preparing'
  return statusStyle[order.status] ?? 'status-cancelled'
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
      <div class="flex items-center gap-1.5">
        <SessionServiceButton
          :session-id="sessionId"
          :store-name="session?.store.name"
          :table-name="session?.tableName"
          :party-size="session?.partySize"
          :visible="serviceVisible"
          pill
        />
        <button
          class="press hit-area icon-btn h-8 gap-1 whitespace-nowrap px-2.5"
          style="width: auto"
          aria-label="门店信息"
          @click="goInfo"
        >
          <AppIcon name="info" :size="15" />
          <span class="text-[12px] font-medium">门店</span>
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
            <p class="type-serif text-[22px] font-semibold leading-none">{{ activeMakingCount }}</p>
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

      <!-- 稍后上菜提示：顾客通知服务员，员工确认叫起后才开始制作 -->
      <section v-if="heldOrders.length > 0 && session.status === 'OPEN'" class="mt-4">
        <div class="card overflow-hidden">
          <div class="flex items-start gap-3 p-4">
            <span
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-accent)]"
            >
              <AppIcon name="clock" :size="17" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="text-[14px] font-semibold">有 {{ heldOrders.length }} 轮菜品稍后上菜</p>
              <p class="mt-1 text-[12px] leading-relaxed text-[var(--c-muted)]">
                后厨还没开始做。人齐了或想上菜时，通知服务员确认后开始制作。
              </p>
            </div>
          </div>
          <div class="border-t border-[var(--c-border)] bg-[var(--c-surface)] px-4 py-3">
            <div
              v-if="callSent"
              class="flex items-center gap-2 text-[12px] font-medium text-[var(--c-primary)]"
            >
              <span
                class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[10px] leading-none text-[var(--c-on-primary)]"
              >
                ✓
              </span>
              <span>已通知服务员 · 等待确认</span>
            </div>
            <div
              v-else-if="callQueued"
              class="flex items-center gap-2 text-[12px] font-medium text-[var(--c-muted)]"
            >
              <span
                class="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[var(--c-border)] border-t-[var(--c-primary)]"
              />
              <span>正在通知服务员…</span>
            </div>
            <button
              v-else-if="canRequestCall"
              class="press btn-primary"
              :disabled="calling"
              @click="callConfirmOpen = true"
            >
              <span
                v-if="calling"
                class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
              />
              {{ calling ? '正在通知…' : callFailed ? '重新通知服务员' : '通知服务员开始上菜' }}
            </button>
            <p v-else-if="chatPreparing" class="text-center text-[12px] text-[var(--c-muted)]">
              正在准备通知入口…
            </p>
            <p v-else class="text-[12px] leading-relaxed text-[var(--c-muted)]">
              在线通知暂不可用，请直接告知服务员「可以上菜了」。
            </p>
          </div>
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
              <span :class="['status-chip', orderStatusClass(order)]">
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
          <span v-else class="flex-1">请以门店结账为准：用餐结束后请联系服务员收款；如需退菜、修改订单或帮助，可在右上角点「服务」联系服务员。</span>
        </div>
      </section>
      </div>
    </template>

    <!-- 底部操作：仅可继续加菜时展示；状态交给顶部状态徽标与实时刷新，不设手动刷新 -->
    <div v-if="session && canAddMore" class="bottom-bar consumer-bottom-bar">
      <div class="grid grid-cols-1">
        <button class="press btn-primary" @click="goMenu">
          <AppIcon name="plus" :size="17" />
          继续加菜
        </button>
      </div>
    </div>

    <!-- 通知上菜前确认：一旦发出员工会开始整桌叫起，避免误触 -->
    <BottomSheet
      :open="callConfirmOpen"
      title="现在开始上菜？"
      @close="callConfirmOpen = false"
    >
      <div class="px-5 pb-5 pt-3">
        <p class="text-[14px] leading-[1.8] text-[var(--c-muted)]">
          将通知服务员把本桌 {{ heldOrders.length }} 轮稍后上菜的菜品开始制作。如果还在等人，可以先不通知。
        </p>
        <div class="mt-5 grid grid-cols-2 gap-2.5">
          <button class="press btn-secondary" :disabled="calling" @click="callConfirmOpen = false">
            再等等
          </button>
          <button class="press btn-primary" :disabled="calling" @click="requestCall">
            <span
              v-if="calling"
              class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
            />
            {{ calling ? '正在通知…' : '通知服务员' }}
          </button>
        </div>
      </div>
    </BottomSheet>
  </div>
</template>
