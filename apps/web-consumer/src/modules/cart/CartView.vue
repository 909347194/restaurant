<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { backToMenu } from '@/shared/navigation'
import { useQueryClient } from '@tanstack/vue-query'
import {
  ConsumerApiError,
  canSubmitCart,
  cartItemSummary,
  consumerErrorMessage,
  consumerQueryKeys,
  formatMoney,
  newOpId,
  orderTimingNotice,
  sessionOrderBlockReason,
} from '@restaurant/consumer-core'
import { CONSUMER_CART_MAX_QUANTITY, CONSUMER_CART_REMARK_MAX_LENGTH, CONSUMER_ORDER_REMARK_MAX_LENGTH } from '@restaurant/shared/constants'
import type { ConsumerCart } from '@restaurant/shared'
import { consumerApi, track } from '@/shared/api'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import Stepper from '@/shared/ui/QuantityStepper.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import { useConsumerQueries } from '@/modules/session/useSession'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const sessionId = String(route.params.sessionId ?? '')
const { token, session, cartQuery, orderable, sessionQuery } = useConsumerQueries(sessionId)

const orderRemark = ref('')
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
  try {
    const result = await consumerApi.submitOrder(token.value, {
      opId: pendingOrderOpId,
      ...(orderRemark.value.trim() ? { remark: orderRemark.value.trim() } : {}),
    })
    pendingOrderOpId = null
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
      payLater ? '订单已提交，请到前台付款，付款后开始制作' : '下单成功，后厨已收到',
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
    <header class="glass-header sticky top-0 z-20 flex items-center justify-between px-4 py-3 safe-top">
      <div class="flex items-center gap-3">
        <button
          class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
          aria-label="返回菜单"
          @click="goMenu"
        >
          <AppIcon name="arrow-left" :size="19" />
        </button>
        <h1 class="text-[16px] font-semibold">购物车</h1>
      </div>
      <button
        v-if="items.length > 0"
        class="press rounded-full px-3 py-1.5 text-[13px] font-medium text-[var(--c-muted)] disabled:opacity-40"
        :disabled="clearing"
        @click="clearConfirmOpen = true"
      >
        清空
      </button>
    </header>

    <!-- 非可下单态提示 -->
    <div
      v-if="!canOrder && session"
      class="mx-4 mt-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-3 text-[13px] leading-relaxed text-amber-800"
    >
      <AppIcon name="warning" :size="16" class="mt-0.5 shrink-0" />
      <span>{{ blockReason }}</span>
    </div>

    <div class="px-4 pt-3">
      <div
        v-if="payNotice"
        class="mb-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-800"
      >
        <AppIcon name="clock" :size="16" class="mt-0.5 shrink-0" />
        <span>{{ payNotice }}</span>
      </div>
      <div class="flex items-center gap-2 rounded-2xl bg-[var(--c-primary-weak)] px-3.5 py-2.5 text-[12px] text-[var(--c-primary)]">
        <span class="relative flex h-2 w-2">
          <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--c-primary)] opacity-50" />
          <span class="relative inline-flex h-2 w-2 rounded-full bg-[var(--c-primary)]" />
        </span>
        同桌共享购物车，伙伴加入或修改会实时同步
      </div>

      <!-- 售罄/不可用提示 -->
      <div
        v-if="unavailableItems.length > 0"
        class="mt-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-red-700"
      >
        <div class="flex items-center gap-1.5 font-semibold">
          <AppIcon name="warning" :size="16" />
          以下菜品已售罄或暂不可点，请移除后提交
        </div>
        <ul class="mt-2 space-y-1 pl-5 text-[12px] leading-relaxed">
          <li v-for="item in unavailableItems" :key="item.id" class="list-disc">
            {{ item.goodsName }}（{{ item.unavailableReason || '已售罄' }}）
          </li>
        </ul>
      </div>

      <!-- 加载 -->
      <div v-if="cartQuery.isPending.value && !cart" class="mt-4 space-y-3">
        <div v-for="i in 3" :key="i" class="skeleton h-24 rounded-3xl" />
      </div>

      <!-- 空车 -->
      <div v-else-if="items.length === 0" class="card mt-4 flex flex-col items-center px-6 py-14 text-center">
        <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
          <AppIcon name="bag" :size="28" />
        </div>
        <p class="mt-4 text-[16px] font-semibold">购物车还是空的</p>
        <p class="mt-1 text-[13px] text-[var(--c-muted)]">去菜单挑几道喜欢的菜吧</p>
        <button
          class="press mt-5 rounded-full bg-[var(--c-primary)] px-6 py-2.5 text-[14px] font-semibold text-[var(--c-on-primary)]"
          @click="goMenu"
        >
          去点菜
        </button>
      </div>

      <template v-else>
        <div class="mt-3 space-y-2.5">
          <article
            v-for="item in items"
            :key="item.id"
            class="card p-3.5"
            :class="{ 'ring-1 ring-red-200': !item.available }"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <h3 class="truncate text-[15px] font-semibold">{{ item.goodsName }}</h3>
                  <span
                    v-if="item.addedBySelf === false"
                    class="shrink-0 rounded-full bg-[var(--c-primary-weak)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--c-primary)]"
                  >
                    同桌加的
                  </span>
                  <span
                    v-else-if="item.addedBySelf === true"
                    class="shrink-0 rounded-full bg-[var(--c-surface-2)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--c-muted)]"
                  >
                    我加的
                  </span>
                  <span
                    v-if="!item.available"
                    class="shrink-0 rounded-full bg-red-100 px-1.5 py-0.5 text-[12px] font-medium text-red-600"
                  >
                    {{ item.unavailableReason || '不可点' }}
                  </span>
                </div>
                <p v-if="cartItemSummary(item)" class="mt-1 truncate text-[12px] text-[var(--c-muted)]">
                  {{ cartItemSummary(item) }}
                </p>
                <p v-if="item.remark && editingId !== item.id" class="mt-1 text-[12px] text-[var(--c-muted)]">
                  备注：{{ item.remark }}
                </p>
              </div>
              <button
                class="press flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--c-muted)]"
                :disabled="busyItemIds.has(item.id)"
                aria-label="删除菜品"
                @click="removeItem(item.id)"
              >
                <AppIcon name="trash" :size="17" />
              </button>
            </div>

            <!-- 行备注编辑 -->
            <div v-if="editingId === item.id" class="mt-2.5">
              <input
                v-model="editingRemark"
                type="text"
                :maxlength="CONSUMER_CART_REMARK_MAX_LENGTH"
                placeholder="口味备注（选填）"
                class="w-full rounded-xl bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--c-primary)]/25"
                @keyup.enter="saveRemark(item.id)"
              />
              <div class="mt-1.5 flex items-center justify-between gap-2">
                <span class="text-[12px] text-[var(--c-muted)]">
                  {{ editingRemark.length }}/{{ CONSUMER_CART_REMARK_MAX_LENGTH }}
                </span>
                <div class="flex shrink-0 gap-2">
                  <button
                    class="press rounded-xl bg-[var(--c-surface-2)] px-3.5 py-2 text-[13px] font-medium"
                    @click="editingId = null"
                  >
                    取消
                  </button>
                  <button
                    class="press rounded-xl bg-[var(--c-primary)] px-3.5 py-2 text-[13px] font-semibold text-[var(--c-on-primary)]"
                    @click="saveRemark(item.id)"
                  >
                    保存
                  </button>
                </div>
              </div>
            </div>

            <div class="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
              <div>
                <p class="text-[15px] font-bold text-[var(--c-primary)]">{{ formatMoney(item.lineAmount) }}</p>
                <p class="mt-0.5 text-[12px] text-[var(--c-muted)]">单价 {{ formatMoney(item.unitPrice) }}</p>
              </div>
              <div class="ml-auto flex shrink-0 items-center gap-2">
                <button
                  v-if="editingId !== item.id"
                  class="press rounded-full bg-[var(--c-surface-2)] px-2.5 py-1.5 text-[12px] text-[var(--c-muted)]"
                  @click="startEditRemark(item.id, item.remark)"
                >
                  {{ item.remark ? '改备注' : '加备注' }}
                </button>
                <Stepper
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
            <label for="order-remark" class="text-[14px] font-semibold">整单备注</label>
            <span class="text-[12px] text-[var(--c-muted)]">
              {{ orderRemark.length }}/{{ CONSUMER_ORDER_REMARK_MAX_LENGTH }}
            </span>
          </div>
          <textarea
            id="order-remark"
            v-model="orderRemark"
            rows="2"
            :maxlength="CONSUMER_ORDER_REMARK_MAX_LENGTH"
            placeholder="如：一起上菜、忌口等（选填）"
            class="mt-2 w-full resize-none rounded-xl bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--c-primary)]/25"
          />
        </div>
      </template>
    </div>

    <!-- 底部提交栏 -->
    <div
      v-if="cart && items.length > 0"
      class="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 glass-header px-4 pt-3 safe-bottom"
    >
      <div class="mb-2 flex items-end justify-between px-1">
        <span class="text-[13px] text-[var(--c-muted)]">
          共 {{ cart.itemCount }} 件
          <template v-if="unavailableItems.length > 0"> · 含不可点菜品</template>
        </span>
        <span class="text-[19px] font-bold text-[var(--c-primary)]">
          合计 {{ formatMoney(cart.totalAmount) }}
        </span>
      </div>
      <button
        class="press flex w-full items-center justify-center gap-2 rounded-full py-3.5 text-[15px] font-semibold shadow-lg disabled:opacity-45"
        :class="
          canSubmitCart(cart) && canOrder
            ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
            : 'bg-[var(--c-surface-2)] text-[var(--c-muted)]'
        "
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
        <div
          v-if="payNotice"
          class="mb-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-800"
        >
          <AppIcon name="clock" :size="16" class="mt-0.5 shrink-0" />
          <span>{{ payNotice }}</span>
        </div>
        <p class="text-[13px] leading-relaxed text-[var(--c-muted)]">
          将提交全桌共享购物车中的全部菜品，同桌伙伴会同步看到这笔订单。
        </p>
        <div
          v-if="unavailableItems.length > 0"
          class="mt-3 rounded-2xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[12px] leading-relaxed text-red-700"
        >
          有菜品刚变为不可点（{{ unavailableItems.map((item) => item.goodsName).join('、') }}），请先返回购物车移除后再提交。
        </div>
        <div class="mt-3 max-h-[220px] space-y-2 overflow-y-auto rounded-2xl bg-[var(--c-surface-2)] p-3">
          <div
            v-for="item in items"
            :key="item.id"
            class="flex items-start justify-between gap-3 text-[13px]"
          >
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{{ item.goodsName }} × {{ item.quantity }}</p>
              <p v-if="cartItemSummary(item)" class="mt-0.5 truncate text-[12px] text-[var(--c-muted)]">
                {{ cartItemSummary(item) }}
              </p>
              <p v-if="item.remark" class="mt-0.5 truncate text-[12px] text-[var(--c-muted)]">
                备注：{{ item.remark }}
              </p>
            </div>
            <span class="shrink-0 font-semibold">{{ formatMoney(item.lineAmount) }}</span>
          </div>
        </div>
        <div class="mt-3 flex items-center justify-between px-1">
          <span class="text-[13px] text-[var(--c-muted)]">共 {{ cart?.itemCount ?? 0 }} 件</span>
          <span class="text-[17px] font-bold text-[var(--c-primary)]">
            合计 {{ formatMoney(cart?.totalAmount ?? 0) }}
          </span>
        </div>
        <p v-if="orderRemark.trim()" class="mt-2 px-1 text-[12px] text-[var(--c-muted)]">
          整单备注：{{ orderRemark.trim() }}
        </p>
        <div class="mt-5 grid grid-cols-2 gap-2.5">
          <button
            class="press rounded-full bg-[var(--c-surface-2)] py-3 text-[14px] font-medium"
            @click="submitConfirmOpen = false"
          >
            再检查一下
          </button>
          <button
            class="press flex items-center justify-center gap-2 rounded-full bg-[var(--c-primary)] py-3 text-[14px] font-semibold text-[var(--c-on-primary)] shadow-md disabled:opacity-50"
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
        <p class="text-[14px] leading-relaxed text-[var(--c-muted)]">
          将移除同桌共享购物车里的全部 {{ items.length }} 种菜品（共 {{ cart?.itemCount ?? 0 }} 件），同行的伙伴也会同步看到清空结果。
        </p>
        <div class="mt-5 grid grid-cols-2 gap-2.5">
          <button
            class="press rounded-full bg-[var(--c-surface-2)] py-3 text-[14px] font-medium"
            @click="clearConfirmOpen = false"
          >
            取消
          </button>
          <button
            class="press rounded-full bg-red-600 py-3 text-[14px] font-semibold text-white shadow-md disabled:opacity-50"
            :disabled="clearing"
            @click="clearCart"
          >
            {{ clearing ? '清空中…' : '确认清空' }}
          </button>
        </div>
      </div>
    </BottomSheet>
  </div>
</template>
