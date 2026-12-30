<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { backToMenu } from '@/shared/navigation'
import { useQueryClient } from '@tanstack/vue-query'
import {
  CONSUMER_HOLD_LATER_LABEL,
  CONSUMER_HOLD_NOW_LABEL,
  ConsumerApiError,
  canSubmitCart,
  cartItemSummary,
  consumerErrorMessage,
  consumerQueryKeys,
  formatMoney,
  formatPricePerUnit,
  formatWeightQuantity,
  heldOrdersOf,
  isPendingWeight,
  newOpId,
  orderTimingNotice,
  sessionOrderBlockReason,
} from '@restaurant/consumer-core'
import { CONSUMER_CART_MAX_QUANTITY, CONSUMER_CART_REMARK_MAX_LENGTH, CONSUMER_ORDER_REMARK_MAX_LENGTH, CONSUMER_WEIGHTED_ORDER_NOTE, CONSUMER_WEIGHTED_PENDING_LABEL } from '@restaurant/shared/constants'
import type { ConsumerCart } from '@restaurant/shared'
import { consumerApi, track } from '@/shared/api'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import Stepper from '@/shared/ui/QuantityStepper.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import { useGuestStore } from '@/stores/guest'
import { useConsumerQueries } from '@/modules/session/useSession'
import SessionServiceButton from '@/modules/session/SessionServiceButton.vue'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const sessionId = String(route.params.sessionId ?? '')
const { token, session, cartQuery, orderable, sessionQuery } = useConsumerQueries(sessionId)
const guest = useGuestStore()
const serviceVisible = computed(() => {
  const status = session.value?.status
  return !guest.staff && (status === 'OPEN' || status === 'SETTLED')
})

const orderRemark = ref('')
/** 上菜安排：本轮默认继承「本桌是否已有稍后上菜单」，但顾客可显式切回现在上菜 */
type HoldChoice = 'now' | 'later'
const holdChoice = ref<HoldChoice>('now')
const holdTouched = ref(false)
const heldOrders = computed(() => heldOrdersOf(session.value?.orders ?? []))
const heldCount = computed(() => heldOrders.value.length)
watch(
  heldOrders,
  (list) => {
    if (!holdTouched.value) holdChoice.value = list.length > 0 ? 'later' : 'now'
  },
  { immediate: true },
)
function selectHold(next: HoldChoice): void {
  holdTouched.value = true
  holdChoice.value = next
}
const busyItemIds = ref<Set<string>>(new Set())
const editingId = ref<string | null>(null)
const editingRemark = ref('')
const submitting = ref(false)
const clearing = ref(false)
const clearConfirmOpen = ref(false)
const submitConfirmOpen = ref(false)
let pendingOrderOpId: string | null = null

const cart = computed(() => cartQuery.data.value ?? null)
const items = computed(() => [...(cart.value?.items ?? [])].sort((a, b) => a.id.localeCompare(b.id)))
const unavailableItems = computed(() => items.value.filter((i) => !i.available))
const hasPendingWeighted = computed(() => items.value.some(isPendingWeight))
const canOrder = computed(() => orderable.value)
const blockReason = computed(() =>
  session.value ? sessionOrderBlockReason(session.value, 'detail') : '',
)
const payNotice = computed(() => orderTimingNotice(session.value?.settings.orderTiming))

// 确认单打开期间若同桌清空/提交了购物车：自动关闭并提示，避免停留在空清单上
watch(items, (next) => {
  if (submitConfirmOpen.value && next.length === 0 && !submitting.value) {
    submitConfirmOpen.value = false
    toast('同桌刚清空了购物车，请重新选择菜品', 'error')
  }
})

function setCart(next: ConsumerCart): void {
  queryClient.setQueryData(consumerQueryKeys.cart(sessionId), next)
  pendingOrderOpId = null
}

async function mutateItem(itemId: string, fn: () => Promise<ConsumerCart>): Promise<void> {
  if (busyItemIds.value.has(itemId)) return
  busyItemIds.value.add(itemId)
  try {
    setCart(await fn())
  } catch (err) {
    toast(err instanceof Error ? err.message : '操作失败，请重试', 'error')
    void cartQuery.refetch()
    void sessionQuery.refetch()
  } finally {
    busyItemIds.value.delete(itemId)
  }
}

function updateQuantity(itemId: string, quantity: number): void {
  void mutateItem(itemId, () =>
    consumerApi.updateCartItem(token.value, itemId, { opId: newOpId(), quantity }),
  )
}

function removeItem(itemId: string): void {
  void mutateItem(itemId, () => consumerApi.removeCartItem(token.value, itemId, newOpId()))
}

function startEditRemark(itemId: string, current: string | null): void {
  editingId.value = itemId
  editingRemark.value = current ?? ''
}

function saveRemark(itemId: string): void {
  const remark = editingRemark.value.trim()
  editingId.value = null
  void mutateItem(itemId, () =>
    consumerApi.updateCartItem(token.value, itemId, {
      opId: newOpId(),
      remark: remark || null,
    }),
  )
}

async function clearCart(): Promise<void> {
  if (clearing.value || items.value.length === 0) return
  clearConfirmOpen.value = false
  clearing.value = true
  try {
    setCart(await consumerApi.clearCart(token.value, newOpId()))
    toast('已清空购物车')
  } catch (err) {
    toast(err instanceof Error ? err.message : '清空失败', 'error')
    void cartQuery.refetch()
  } finally {
    clearing.value = false
  }
}

function openSubmitConfirm(): void {
  const current = cart.value
  if (submitting.value || !current || !canSubmitCart(current)) return
  if (!canOrder.value) {
    toast(blockReason.value || '当前暂不可下单')
    return
  }
  submitConfirmOpen.value = true
}

async function submit(): Promise<void> {
  if (submitting.value) return
  const current = cart.value
  if (!current || !canSubmitCart(current)) {
    submitConfirmOpen.value = false
    toast('同桌刚更新了购物车，请确认最新菜品后再提交', 'error')
    void cartQuery.refetch()
    return
  }
  if (!canOrder.value) {
    submitConfirmOpen.value = false
    toast(blockReason.value || '当前暂不可下单')
    return
  }
  submitting.value = true
  pendingOrderOpId ??= newOpId()
  const holdSelected = holdChoice.value === 'later'
  try {
    const result = await consumerApi.submitOrder(token.value, {
      opId: pendingOrderOpId,
      ...(orderRemark.value.trim() ? { remark: orderRemark.value.trim() } : {}),
      // 显式传 true/false：false 让本轮在本桌等叫时也立即制作，不再被静默继承
      hold: holdSelected,
    })
    pendingOrderOpId = null
    holdTouched.value = false
    holdChoice.value =
      heldOrdersOf(result.session.orders ?? []).length > 0 ? 'later' : 'now'
    submitConfirmOpen.value = false
    queryClient.setQueryData(consumerQueryKeys.session(sessionId), result.session)
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId) })
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId) })
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId) })
    const payLater = result.session.settings.orderTiming === 'ON_PAY'
    track(
      'order_submitted',
      {
        itemCount: current.itemCount,
        totalAmount: current.totalAmount,
        orderTiming: result.session.settings.orderTiming,
      },
      token.value,
    )
    toast(
      payLater
        ? '订单已提交，请到前台付款，付款后开始制作'
        : holdSelected
          ? '下单成功，已选稍后上菜，想上时在订单页通知服务员'
          : '下单成功，后厨已收到',
      'success',
    )
    void router.replace({ path: `/s/${sessionId}/orders`, query: { submitted: '1' } })
  } catch (err) {
    submitConfirmOpen.value = false
    const message = consumerErrorMessage(undefined, err instanceof Error ? err.message : undefined)
    const code = err instanceof ConsumerApiError ? err.code : 0
    track('order_submit_failed', { code }, token.value)
    toast(message, 'error')
    // 失败原因可能是菜品售罄/改价/下架或桌会话状态变化：购物车、菜单、会话都立即对齐服务端最新状态
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId) })
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId) })
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId) })
  } finally {
    submitting.value = false
  }
}

function goMenu(): void {
  backToMenu(router, sessionId)
}
</script>

<template>
  <div class="min-h-[100dvh] pb-40">
    <header class="glass-header session-subheader sticky top-0 z-20 flex items-center justify-between px-4 py-3 safe-top">
      <div class="flex items-center gap-3">
        <button class="press hit-area icon-btn h-9 w-9" aria-label="返回菜单" @click="goMenu">
          <AppIcon name="arrow-left" :size="17" />
        </button>
        <div>
          <p class="eyebrow">Your Order</p>
          <h1 class="type-serif mt-1 text-[18px] leading-none">购物车</h1>
        </div>
      </div>
      <div class="flex items-center gap-1">
        <SessionServiceButton
          :session-id="sessionId"
          :store-name="session?.store.name"
          :table-name="session?.tableName"
          :party-size="session?.partySize"
          :visible="serviceVisible"
        />
        <button
          v-if="items.length > 0"
          class="press px-2 py-1.5 text-[12px] tracking-[0.06em] text-[var(--c-muted)] disabled:opacity-40"
          :disabled="clearing"
          @click="clearConfirmOpen = true"
        >
          清空
        </button>
      </div>
    </header>

    <div class="page-frame">
    <!-- 非可下单态提示 -->
    <div v-if="!canOrder && session" class="notice notice-warn mt-3">
      <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
      <span>{{ blockReason }}</span>
    </div>

    <div class="pt-3">
      <div v-if="payNotice" class="notice notice-warn mb-3">
        <AppIcon name="clock" :size="15" class="mt-0.5 shrink-0" />
        <span>{{ payNotice }}</span>
      </div>
      <div class="mb-3 flex items-center justify-center gap-2 border-y border-[var(--c-border)]/70 py-2 text-[11px] tracking-[0.05em] text-[var(--c-muted)]">
        <span class="relative flex h-1.5 w-1.5">
          <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--c-accent)] opacity-50" />
          <span class="relative inline-flex h-1.5 w-1.5 rounded-full bg-[var(--c-accent)]" />
        </span>
        同桌共享购物车，伙伴加入或修改会实时同步
      </div>

      <!-- 售罄/不可用提示 -->
      <div v-if="unavailableItems.length > 0" class="notice notice-danger mb-3">
        <div class="flex flex-1 flex-col gap-1.5">
          <div class="flex items-center gap-1.5 font-semibold">
            <AppIcon name="warning" :size="15" />
            以下菜品已售罄或暂不可点，请移除后提交
          </div>
          <ul class="space-y-1 pl-5 text-[11px] leading-relaxed">
            <li v-for="item in unavailableItems" :key="item.id" class="list-disc">
              {{ item.goodsName }}（{{ item.unavailableReason || '已售罄' }}）
            </li>
          </ul>
        </div>
      </div>

      <!-- 加载 -->
      <div v-if="cartQuery.isPending.value && !cart" class="mt-4 space-y-3">
        <div v-for="i in 3" :key="i" class="skeleton h-28 rounded-2xl" />
      </div>

      <!-- 空车 -->
      <div v-else-if="items.length === 0" class="card mt-5 flex flex-col items-center px-6 py-14 text-center">
        <div class="flex h-16 w-16 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-muted)]">
          <AppIcon name="bag" :size="26" />
        </div>
        <p class="type-serif mt-5 text-[18px] font-semibold">购物车还是空的</p>
        <p class="mt-2 text-[12px] tracking-[0.03em] text-[var(--c-muted)]">去菜单挑几道喜欢的菜吧</p>
        <button class="btn-primary mt-6 max-w-[160px]" @click="goMenu">去点菜</button>
      </div>

      <template v-else>
        <div class="mt-1 space-y-3">
          <article
            v-for="item in items"
            :key="item.id"
            class="card p-4"
            :class="{ 'border-[#d8a79d]': !item.available }"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <h3 class="type-serif truncate text-[16px] leading-snug">{{ item.goodsName }}</h3>
                  <span
                    v-if="item.addedBySelf === false"
                    class="shrink-0 rounded border border-[var(--c-accent)]/45 px-1.5 py-0.5 text-[10px] font-medium tracking-[0.04em] text-[var(--c-accent)]"
                  >
                    同桌加的
                  </span>
                  <span
                    v-else-if="item.addedBySelf === true"
                    class="shrink-0 rounded border border-[var(--c-border)] px-1.5 py-0.5 text-[10px] tracking-[0.04em] text-[var(--c-muted)]"
                  >
                    我加的
                  </span>
                  <span
                    v-if="!item.available"
                    class="shrink-0 rounded border border-[#e6bcb2] bg-[#f9e8e3] px-1.5 py-0.5 text-[10px] font-medium text-[#7c2b20]"
                  >
                    {{ item.unavailableReason || '不可点' }}
                  </span>
                </div>
                <p v-if="cartItemSummary(item)" class="mt-1.5 truncate text-[12px] text-[var(--c-muted)]">
                  {{ cartItemSummary(item) }}
                </p>
                <p v-if="item.remark && editingId !== item.id" class="mt-1 text-[12px] leading-relaxed text-[var(--c-muted)]">
                  备注：{{ item.remark }}
                </p>
              </div>
              <button
                class="press flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--c-muted)]"
                :disabled="busyItemIds.has(item.id)"
                aria-label="删除菜品"
                @click="removeItem(item.id)"
              >
                <AppIcon name="trash" :size="16" />
              </button>
            </div>

            <!-- 行备注编辑 -->
            <div v-if="editingId === item.id" class="mt-3">
              <input
                v-model="editingRemark"
                type="text"
                :maxlength="CONSUMER_CART_REMARK_MAX_LENGTH"
                placeholder="口味备注（选填）"
                class="field"
                @keyup.enter="saveRemark(item.id)"
              />
              <div class="mt-2 flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--c-muted)]">
                  {{ editingRemark.length }}/{{ CONSUMER_CART_REMARK_MAX_LENGTH }}
                </span>
                <div class="flex shrink-0 gap-2">
                  <button
                    class="press rounded-[10px] border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-2 text-[12px] font-medium"
                    @click="editingId = null"
                  >
                    取消
                  </button>
                  <button
                    class="press rounded-[10px] bg-[var(--c-primary)] px-3.5 py-2 text-[12px] font-semibold tracking-[0.03em] text-[var(--c-on-primary)]"
                    @click="saveRemark(item.id)"
                  >
                    保存
                  </button>
                </div>
              </div>
            </div>

            <div class="mt-3.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-t border-[var(--c-border)] pt-3">
              <div>
                <p
                  class="font-sans text-[14px] font-medium"
                  :class="isPendingWeight(item) ? 'text-[var(--c-accent)]' : 'text-[var(--c-text)]/75'"
                >
                  {{ isPendingWeight(item) ? CONSUMER_WEIGHTED_PENDING_LABEL : formatMoney(item.lineAmount) }}
                </p>
                <p class="mt-1 text-[11px] tracking-[0.03em] text-[var(--c-muted)]">
                  单价 {{ formatPricePerUnit(item.unitPrice, item.unit) }}
                </p>
                <p v-if="item.pricingType === 'WEIGHTED'" class="mt-0.5 text-[11px] text-[var(--c-muted)]">
                  {{ isPendingWeight(item) ? '下单后由服务员称重并录入金额' : `称重 ${formatWeightQuantity(item, item.unit)}` }}
                </p>
              </div>
              <div class="ml-auto flex shrink-0 items-center gap-2.5">
                <button
                  v-if="editingId !== item.id"
                  class="press rounded-md border border-[var(--c-border)] px-2.5 py-1.5 text-[12px] tracking-[0.03em] text-[var(--c-muted)]"
                  @click="startEditRemark(item.id, item.remark)"
                >
                  {{ item.remark ? '改备注' : '加备注' }}
                </button>
                <span
                  v-if="item.pricingType === 'WEIGHTED'"
                  class="rounded-full border border-[var(--c-border)] px-2.5 py-1.5 text-[11px] text-[var(--c-muted)]"
                >
                  1 份 · 称重
                </span>
                <Stepper
                  v-else
                  :model-value="item.quantity"
                  :min="1"
                  :max="CONSUMER_CART_MAX_QUANTITY"
                  :disabled="busyItemIds.has(item.id) || !item.available"
                  @update:model-value="(v) => updateQuantity(item.id, v)"
                />
              </div>
            </div>
          </article>
        </div>

        <!-- 整单备注 -->
        <div class="card mt-3 p-4">
          <div class="flex items-center justify-between">
            <label for="order-remark" class="text-[13px] font-semibold tracking-[0.05em]">整单备注</label>
            <span class="text-[11px] text-[var(--c-muted)]">
              {{ orderRemark.length }}/{{ CONSUMER_ORDER_REMARK_MAX_LENGTH }}
            </span>
          </div>
          <textarea
            id="order-remark"
            v-model="orderRemark"
            rows="2"
            :maxlength="CONSUMER_ORDER_REMARK_MAX_LENGTH"
            placeholder="如：一起上菜、忌口等（选填）"
            class="field mt-2.5 resize-none"
          />
        </div>

        <!-- 上菜安排：用顾客语言表达，不暴露后厨「等叫 / 叫起」术语 -->
        <div class="card mt-3 p-4">
          <div class="flex items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="text-[13px] font-semibold tracking-[0.05em]">上菜安排</p>
              <p class="mt-1 text-[11px] leading-relaxed text-[var(--c-muted)]">
                {{
                  holdChoice === 'later'
                    ? '后厨收到订单后先不制作，想上时再通知服务员'
                    : '提交后后厨立即开始制作'
                }}
              </p>
            </div>
            <span
              class="shrink-0 text-[11px] tracking-[0.04em]"
              :class="holdChoice === 'later' ? 'text-[var(--c-accent)]' : 'text-[var(--c-muted)]'"
            >
              {{ holdChoice === 'later' ? '想上时再通知' : '默认' }}
            </span>
          </div>
          <div class="mt-3 grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="上菜安排">
            <button
              type="button"
              role="radio"
              :aria-checked="holdChoice === 'now'"
              class="press rounded-xl border px-3 py-3 text-left transition-colors"
              :class="
                holdChoice === 'now'
                  ? 'border-[var(--c-primary)] bg-[var(--c-primary-weak)]'
                  : 'border-[var(--c-border)] bg-[var(--c-surface)]'
              "
              @click="selectHold('now')"
            >
              <span class="flex items-center justify-between gap-2">
                <span class="text-[13px] font-semibold">{{ CONSUMER_HOLD_NOW_LABEL }}</span>
                <span
                  class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                  :class="holdChoice === 'now' ? 'border-[var(--c-primary)]' : 'border-[var(--c-border)]'"
                >
                  <span v-if="holdChoice === 'now'" class="h-2 w-2 rounded-full bg-[var(--c-primary)]" />
                </span>
              </span>
              <span class="mt-1.5 block text-[11px] leading-relaxed text-[var(--c-muted)]">
                后厨马上开始制作
              </span>
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="holdChoice === 'later'"
              class="press rounded-xl border px-3 py-3 text-left transition-colors"
              :class="
                holdChoice === 'later'
                  ? 'border-[var(--c-primary)] bg-[var(--c-primary-weak)]'
                  : 'border-[var(--c-border)] bg-[var(--c-surface)]'
              "
              @click="selectHold('later')"
            >
              <span class="flex items-center justify-between gap-2">
                <span class="text-[13px] font-semibold">{{ CONSUMER_HOLD_LATER_LABEL }}</span>
                <span
                  class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                  :class="holdChoice === 'later' ? 'border-[var(--c-primary)]' : 'border-[var(--c-border)]'"
                >
                  <span v-if="holdChoice === 'later'" class="h-2 w-2 rounded-full bg-[var(--c-primary)]" />
                </span>
              </span>
              <span class="mt-1.5 block text-[11px] leading-relaxed text-[var(--c-muted)]">
                先不制作，想上时通知服务员
              </span>
            </button>
          </div>
          <p
            v-if="heldCount > 0"
            class="mt-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--c-muted)]"
          >
            <span class="mt-1 h-1 w-1 shrink-0 rounded-full bg-[var(--c-accent)]" />
            <span>
              本桌已有 {{ heldCount }} 轮{{ CONSUMER_HOLD_LATER_LABEL }}，本轮默认继续；想让这几道先上，可选「{{ CONSUMER_HOLD_NOW_LABEL }}」。
            </span>
          </p>
        </div>
      </template>
    </div>
    </div>

    <!-- 底部提交栏 -->
    <div
      v-if="cart && items.length > 0"
      class="bottom-bar consumer-bottom-bar"
    >
      <div class="mb-2.5 flex items-end justify-between px-1">
        <span class="text-[11px] tracking-[0.05em] text-[var(--c-muted)]">
          共 {{ cart.itemCount }} 件
          <template v-if="unavailableItems.length > 0"> · 含不可点菜品</template>
          <template v-if="hasPendingWeighted"> · 含称重菜</template>
        </span>
        <span class="font-sans text-[14px] font-medium text-[var(--c-muted)]">
          {{ hasPendingWeighted ? '已选合计（不含称重菜）' : '合计' }} {{ formatMoney(cart.totalAmount) }}
        </span>
      </div>
      <p v-if="hasPendingWeighted" class="mb-2 px-1 text-[11px] leading-relaxed text-[var(--c-accent)]">
        {{ CONSUMER_WEIGHTED_ORDER_NOTE }}
      </p>
      <button
        class="press btn-primary"
        :data-disabled="!(canSubmitCart(cart) && canOrder)"
        :disabled="submitting || !canSubmitCart(cart) || !canOrder"
        @click="openSubmitConfirm"
      >
        <span v-if="submitting" class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
        {{
          submitting
            ? '正在提交…'
            : !canOrder
              ? blockReason || '当前暂不可下单'
              : cart.hasUnavailable
                ? '请先移除不可点菜品'
                : '提交订单'
        }}
      </button>
    </div>

    <!-- 提交确认：同桌共享购物车，提交前核对全桌清单、付款时机与不可点项 -->
    <BottomSheet :open="submitConfirmOpen" title="确认提交本桌订单" @close="submitConfirmOpen = false">
      <div class="px-5 pb-5 pt-3">
        <div v-if="payNotice" class="notice notice-warn mb-3">
          <AppIcon name="clock" :size="15" class="mt-0.5 shrink-0" />
          <span>{{ payNotice }}</span>
        </div>
        <p class="text-[13px] leading-relaxed text-[var(--c-muted)]">
          将提交全桌共享购物车中的全部菜品，同桌伙伴会同步看到这笔订单。
        </p>
        <div v-if="unavailableItems.length > 0" class="notice notice-danger mt-3">
          有菜品刚变为不可点（{{ unavailableItems.map((item) => item.goodsName).join('、') }}），请先返回购物车移除后再提交。
        </div>
        <div v-if="hasPendingWeighted" class="notice notice-warn mt-3">
          <AppIcon name="info" :size="14" class="mt-0.5 shrink-0" />
          <span>{{ CONSUMER_WEIGHTED_ORDER_NOTE }}</span>
        </div>
        <div class="mt-3.5 max-h-[220px] space-y-3 overflow-y-auto rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)] p-3.5">
          <div
            v-for="item in items"
            :key="item.id"
            class="flex items-start justify-between gap-3 text-[13px]"
          >
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{{ item.goodsName }} × {{ item.quantity }}</p>
              <p v-if="item.pricingType === 'WEIGHTED'" class="mt-0.5 truncate text-[11px] text-[var(--c-muted)]">
                单价 {{ formatPricePerUnit(item.unitPrice, item.unit) }} · 金额由服务员称重后录入
              </p>
              <p v-if="cartItemSummary(item)" class="mt-0.5 truncate text-[11px] text-[var(--c-muted)]">
                {{ cartItemSummary(item) }}
              </p>
              <p v-if="item.remark" class="mt-0.5 truncate text-[11px] text-[var(--c-muted)]">
                备注：{{ item.remark }}
              </p>
            </div>
            <span
              class="shrink-0 text-[13px] font-medium"
              :class="isPendingWeight(item) ? 'text-[var(--c-accent)]' : 'text-[var(--c-text)]/80'"
            >
              {{ isPendingWeight(item) ? CONSUMER_WEIGHTED_PENDING_LABEL : formatMoney(item.lineAmount) }}
            </span>
          </div>
        </div>
        <div class="mt-3.5 flex items-center justify-between border-t border-[var(--c-border)] px-0.5 pt-3">
          <span class="text-[12px] text-[var(--c-muted)]">共 {{ cart?.itemCount ?? 0 }} 件</span>
          <span class="font-sans text-[14px] font-medium text-[var(--c-muted)]">
            {{ hasPendingWeighted ? '已选合计（不含称重菜）' : '合计' }} {{ formatMoney(cart?.totalAmount ?? 0) }}
          </span>
        </div>
        <p v-if="orderRemark.trim()" class="mt-2 px-0.5 text-[12px] leading-relaxed text-[var(--c-muted)]">
          整单备注：{{ orderRemark.trim() }}
        </p>
        <div class="mt-3 rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-3">
          <div class="flex items-center justify-between gap-3">
            <span class="shrink-0 text-[12px] font-medium text-[var(--c-text)]">上菜安排</span>
            <div
              class="flex shrink-0 rounded-lg border border-[var(--c-border)] bg-[var(--c-surface-2)] p-0.5"
              role="radiogroup"
              aria-label="确认上菜安排"
            >
              <button
                type="button"
                role="radio"
                :aria-checked="holdChoice === 'now'"
                class="press rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors"
                :class="
                  holdChoice === 'now'
                    ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                    : 'text-[var(--c-muted)]'
                "
                @click="selectHold('now')"
              >
                {{ CONSUMER_HOLD_NOW_LABEL }}
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="holdChoice === 'later'"
                class="press rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors"
                :class="
                  holdChoice === 'later'
                    ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                    : 'text-[var(--c-muted)]'
                "
                @click="selectHold('later')"
              >
                {{ CONSUMER_HOLD_LATER_LABEL }}
              </button>
            </div>
          </div>
          <p class="mt-2 text-[11px] leading-relaxed text-[var(--c-muted)]">
            {{
              holdChoice === 'later'
                ? '后厨先不制作；想上时在「订单」页通知服务员，确认后开始制作。'
                : '提交后后厨立即开始制作。'
            }}
          </p>
        </div>
        <div class="mt-5 grid grid-cols-2 gap-2.5">
          <button class="press btn-secondary" @click="submitConfirmOpen = false">再检查一下</button>
          <button
            class="press btn-primary"
            :disabled="submitting || !cart || !canSubmitCart(cart) || !canOrder"
            @click="submit"
          >
            <span v-if="submitting" class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
            {{ submitting ? '正在提交…' : payNotice ? '确认提交，去前台付款' : '确认提交' }}
          </button>
        </div>
      </div>
    </BottomSheet>

    <!-- 清空确认：同桌共享购物车，误触会影响整桌 -->
    <BottomSheet :open="clearConfirmOpen" title="清空购物车？" @close="clearConfirmOpen = false">
      <div class="px-5 pb-5 pt-3">
        <p class="text-[14px] leading-[1.8] text-[var(--c-muted)]">
          将移除同桌共享购物车里的全部 {{ items.length }} 种菜品（共 {{ cart?.itemCount ?? 0 }} 件），同行的伙伴也会同步看到清空结果。
        </p>
        <div class="mt-5 grid grid-cols-2 gap-2.5">
          <button class="press btn-secondary" @click="clearConfirmOpen = false">取消</button>
          <button class="press btn-danger" :disabled="clearing" @click="clearCart">
            {{ clearing ? '清空中…' : '确认清空' }}
          </button>
        </div>
      </div>
    </BottomSheet>
  </div>
</template>
