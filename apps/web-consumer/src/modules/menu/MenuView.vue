<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'
import {
  canSubmitCart,
  consumerErrorMessage,
  consumerQueryKeys,
  customerOrderStatusLabel,
  formatMoney,
  groupConsumerMenu,
  needsOptionSheet,
  newOpId,
  sessionOrderBlockReason,
} from '@restaurant/consumer-core'
import type { ConsumerCart, ConsumerMenuItem } from '@restaurant/shared'
import { consumerApi, track } from '@/shared/api'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { resolveTemplate } from '@/shared/templates'
import MenuItemCard from './MenuItemCard.vue'
import OptionSheet from './OptionSheet.vue'
import { useConsumerQueries } from '@/modules/session/useSession'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const sessionId = String(route.params.sessionId ?? '')
const { token, menuQuery, cartQuery, session, orderable } = useConsumerQueries(sessionId)

const activeCategory = ref('all')
const sectionRefs = new Map<string, HTMLElement>()
let manualScrollActive = false
let manualScrollTimer: number | undefined
let scrollTicking = false
const sheetItem = ref<ConsumerMenuItem | null>(null)
const addingIds = ref<Set<string>>(new Set())
const sheetSubmitting = ref(false)
/** 加购幂等键重试缓存：网络超时但服务端已落库时，同配置重试复用 opId，避免重复累加数量 */
const failedAddOps = new Map<string, string>()
const announcementDismissed = ref(
  sessionStorage.getItem(`consumer_announcement:${sessionId}`) === '1',
)

const menu = computed(() => menuQuery.data.value ?? null)
const cart = computed(() => cartQuery.data.value ?? null)
const template = computed(() => resolveTemplate(session.value?.store.templateKey))
const isGroupTemplate = computed(() => template.value.layout === 'group')
const storeHeroTitle = computed(() => session.value?.store.heroTitle?.trim() || '')

const groups = computed(() => (menu.value ? groupConsumerMenu(menu.value) : []))

const displayCart = computed(() => cart.value ?? null)
const canOrder = computed(() => orderable.value)
const cartDisabledReason = computed(() =>
  session.value ? sessionOrderBlockReason(session.value, 'compact') : '',
)

function setSectionRef(id: string, el: Element | null): void {
  if (el instanceof HTMLElement) sectionRefs.set(id, el)
  else sectionRefs.delete(id)
}

function scrollToCategory(id: string): void {
  activeCategory.value = id
  manualScrollActive = true
  if (manualScrollTimer) window.clearTimeout(manualScrollTimer)
  // 滚动结束（无新滚动事件 140ms）后恢复滚动联动；另设兜底超时防止未触发滚动
  manualScrollTimer = window.setTimeout(() => {
    manualScrollActive = false
    updateActiveCategoryFromScroll()
  }, id === 'all' ? 600 : 1000)
  if (id === 'all') {
    window.scrollTo({ top: 0, behavior: 'smooth' })
    return
  }
  const target = sectionRefs.get(id)
  if (target) {
    const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - 128)
    window.scrollTo({ top, behavior: 'smooth' })
  }
}

/** 滚动时同步高亮当前分类：用户手滑菜单也能知道所在分类 */
function updateActiveCategoryFromScroll(): void {
  if (groups.value.length === 0) return
  const topAnchor = document.querySelector('[data-menu-top]')
  if (topAnchor && topAnchor.getBoundingClientRect().top > -12) {
    if (activeCategory.value !== 'all') activeCategory.value = 'all'
    return
  }
  const threshold = 138
  let current = 'all'
  for (const group of groups.value) {
    const el = sectionRefs.get(group.id)
    if (el && el.getBoundingClientRect().top <= threshold) current = group.id
  }
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 8) {
    current = groups.value[groups.value.length - 1]?.id ?? current
  }
  if (activeCategory.value !== current) activeCategory.value = current
}

function onMenuScroll(): void {
  if (manualScrollActive) {
    if (manualScrollTimer) window.clearTimeout(manualScrollTimer)
    manualScrollTimer = window.setTimeout(() => {
      manualScrollActive = false
      updateActiveCategoryFromScroll()
    }, 140)
    return
  }
  if (scrollTicking) return
  scrollTicking = true
  window.requestAnimationFrame(() => {
    scrollTicking = false
    updateActiveCategoryFromScroll()
  })
}

onMounted(() => window.addEventListener('scroll', onMenuScroll, { passive: true }))
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onMenuScroll)
  if (manualScrollTimer) window.clearTimeout(manualScrollTimer)
})

/** 菜单首次加载成功记一次浏览埋点；后续实时刷新不重复记 */
let menuViewedTracked = false
watch(
  menu,
  (next) => {
    if (!next || menuViewedTracked) return
    menuViewedTracked = true
    track('menu_viewed', { itemCount: next.items.length }, token.value)
  },
  { immediate: true },
)

/** 菜单实时刷新后，同步弹层里的菜品（沽清/改名/改价能即时反映） */
watch(menu, (next) => {
  const opened = sheetItem.value
  if (!opened || !next) return
  const updated = next.items.find((item) => item.storeGoodsId === opened.storeGoodsId)
  sheetItem.value = updated ?? null
})

function dismissAnnouncement(): void {
  announcementDismissed.value = true
  sessionStorage.setItem(`consumer_announcement:${sessionId}`, '1')
}

function setCartCache(next: ConsumerCart): void {
  queryClient.setQueryData(consumerQueryKeys.cart(sessionId), next)
}

function addPayloadKey(input: {
  storeGoodsId: string
  skuId?: string
  optionIds?: string[]
  quantity: number
  remark?: string
}): string {
  return JSON.stringify([
    input.storeGoodsId,
    input.skuId ?? '',
    [...(input.optionIds ?? [])].sort(),
    input.quantity,
    input.remark ?? '',
  ])
}

function retryableAddOpId(key: string): string {
  const existing = failedAddOps.get(key)
  if (existing) return existing
  const opId = newOpId()
  failedAddOps.set(key, opId)
  return opId
}

function markAddSucceeded(key: string): void {
  failedAddOps.delete(key)
}

async function handleItemClick(item: ConsumerMenuItem): Promise<void> {
  if (!canOrder.value) {
    toast(cartDisabledReason.value || '当前暂不可点单')
    return
  }
  if (!item.orderable) {
    toast(item.orderableReason || '该菜品暂不可点')
    return
  }
  if (!item.skus.every(Boolean)) return
  if (needsOptionSheet(item)) {
    sheetItem.value = item
    return
  }
  if (addingIds.value.has(item.storeGoodsId)) return
  addingIds.value.add(item.storeGoodsId)
  const payload = {
    storeGoodsId: item.storeGoodsId,
    ...(item.skus[0] ? { skuId: item.skus[0].id } : {}),
    quantity: 1,
  }
  const opKey = addPayloadKey(payload)
  try {
    const next = await consumerApi.addCartItem(token.value, {
      opId: retryableAddOpId(opKey),
      ...payload,
    })
    markAddSucceeded(opKey)
    setCartCache(next)
    track('cart_item_added', { storeGoodsId: item.storeGoodsId, quantity: 1, hasOptions: false }, token.value)
    toast('已加入购物车', 'success')
  } catch (err) {
    toast(consumerErrorMessage(undefined, err instanceof Error ? err.message : undefined), 'error')
    void cartQuery.refetch()
    void menuQuery.refetch()
  } finally {
    addingIds.value.delete(item.storeGoodsId)
  }
}

async function handleSheetAdd(payload: {
  skuId?: string
  optionIds: string[]
  quantity: number
  remark: string
}): Promise<void> {
  const item = sheetItem.value
  if (!item || sheetSubmitting.value) return
  sheetSubmitting.value = true
  const input = {
    storeGoodsId: item.storeGoodsId,
    ...(payload.skuId ? { skuId: payload.skuId } : {}),
    ...(payload.optionIds.length ? { optionIds: payload.optionIds } : {}),
    quantity: payload.quantity,
    ...(payload.remark ? { remark: payload.remark } : {}),
  }
  const opKey = addPayloadKey(input)
  try {
    const next = await consumerApi.addCartItem(token.value, {
      opId: retryableAddOpId(opKey),
      ...input,
    })
    markAddSucceeded(opKey)
    setCartCache(next)
    sheetItem.value = null
    track(
      'cart_item_added',
      { storeGoodsId: item.storeGoodsId, quantity: payload.quantity, hasOptions: true },
      token.value,
    )
    toast('已加入购物车', 'success')
  } catch (err) {
    toast(err instanceof Error ? err.message : '加入购物车失败', 'error')
    void cartQuery.refetch()
    void menuQuery.refetch()
  } finally {
    sheetSubmitting.value = false
  }
}

function goCart(): void {
  void router.push(`/s/${sessionId}/cart`)
}

function goOrders(): void {
  void router.push(`/s/${sessionId}/orders`)
}

</script>

<template>
  <div class="pb-32">
    <!-- 公告 -->
    <div
      v-if="session?.settings.announcement && !announcementDismissed"
      class="mx-4 mt-3 flex items-start gap-2 rounded-2xl bg-[var(--c-primary-weak)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--c-primary)]"
    >
      <AppIcon name="sparkle" :size="16" class="mt-0.5 shrink-0" />
      <p class="flex-1">{{ session.settings.announcement }}</p>
      <button class="press shrink-0 opacity-60" aria-label="关闭公告" @click="dismissAnnouncement">
        <AppIcon name="close" :size="15" />
      </button>
    </div>

    <div data-menu-top />

    <!-- 已下单摘要（老客继续点单时可见进度） -->
    <button
      v-if="session && session.orders.length > 0"
      class="press mx-4 mt-3 flex w-[calc(100%-32px)] items-center gap-3 rounded-2xl bg-[var(--c-surface)] px-4 py-3 text-left shadow-sm"
      @click="goOrders"
    >
      <span class="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
        <AppIcon name="receipt" :size="16" />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block text-[13px] font-semibold">
          已下单 {{ session.orders.length }} 轮 · 最新：{{ customerOrderStatusLabel(session.orders[session.orders.length - 1]!, session.settings.orderTiming) }}
        </span>
        <span class="mt-0.5 block text-[11.5px] text-[var(--c-muted)]">
          待付 {{ formatMoney(session.totals.unpaidAmount) }} · 查看本桌订单
        </span>
      </span>
      <AppIcon name="chevron-right" :size="17" class="text-[var(--c-muted)]" />
    </button>

    <!-- 加载 -->
    <div v-if="menuQuery.isPending.value && !menu" class="px-4 pt-4">
      <div class="flex gap-2">
        <div v-for="i in 4" :key="i" class="skeleton h-9 w-16 rounded-full" />
      </div>
      <div class="mt-4 space-y-3">
        <div v-for="i in 4" :key="i" class="card flex gap-3 p-3">
          <div class="skeleton h-[88px] w-[88px] rounded-2xl" />
          <div class="flex-1 space-y-2 py-1">
            <div class="skeleton h-4 w-1/2 rounded" />
            <div class="skeleton h-3 w-4/5 rounded" />
            <div class="skeleton h-4 w-16 rounded" />
          </div>
        </div>
      </div>
    </div>

    <!-- 错误 -->
    <div v-else-if="menuQuery.isError.value && !menu" class="flex flex-col items-center px-6 pt-20 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
        <AppIcon name="warning" :size="30" />
      </div>
      <p class="mt-4 text-[16px] font-semibold">菜单加载失败</p>
      <p class="mt-1 text-[13px] text-[var(--c-muted)]">请检查网络后重试</p>
      <button
        class="press mt-5 rounded-full bg-[var(--c-primary)] px-6 py-2.5 text-[14px] font-semibold text-[var(--c-on-primary)]"
        @click="menuQuery.refetch()"
      >
        重新加载
      </button>
    </div>

    <!-- 空菜单 -->
    <div v-else-if="menu && menu.items.length === 0" class="flex flex-col items-center px-6 pt-24 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
        <AppIcon name="store" :size="30" />
      </div>
      <p class="mt-4 text-[16px] font-semibold">门店暂未上架菜品</p>
      <p class="mt-1 text-[13px] text-[var(--c-muted)]">请联系服务员获取纸质菜单</p>
    </div>

    <template v-else-if="menu">
      <!-- 聚餐模板：顶部提示条 -->
      <div
        v-if="isGroupTemplate"
        class="mx-4 mt-3 flex items-center gap-3 rounded-3xl bg-[var(--c-primary)] px-4 py-3.5 text-[var(--c-on-primary)] shadow-md"
      >
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white/15">
          <AppIcon name="sparkle" :size="20" />
        </span>
        <div class="min-w-0">
          <p class="truncate text-[15px] font-bold">{{ storeHeroTitle || template.bannerTitle }}</p>
          <p class="mt-0.5 text-[11.5px] opacity-80">左侧选分类，右侧看菜品 · 同桌购物车实时同步</p>
        </div>
      </div>

      <!-- 聚餐模板：左侧分类栏 + 大图菜品卡 -->
      <div v-if="isGroupTemplate" class="flex items-start gap-2.5 px-3 pt-3">
        <nav
          class="no-scrollbar sticky top-[calc(60px+env(safe-area-inset-top))] z-20 flex max-h-[calc(100dvh-150px)] w-[74px] shrink-0 flex-col gap-1.5 overflow-y-auto"
        >
          <button
            class="press shrink-0 rounded-2xl px-2 py-2.5 text-[12px] font-medium leading-tight"
            :aria-pressed="activeCategory === 'all'"
            :class="
              activeCategory === 'all'
                ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-sm'
                : 'bg-[var(--c-surface)] shadow-sm'
            "
            @click="scrollToCategory('all')"
          >
            全部
          </button>
          <button
            v-for="group in groups"
            :key="group.id"
            class="press shrink-0 rounded-2xl px-2 py-2.5 text-[12px] font-medium leading-tight"
            :aria-pressed="activeCategory === group.id"
            :class="
              activeCategory === group.id
                ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-sm'
                : 'bg-[var(--c-surface)] shadow-sm'
            "
            @click="scrollToCategory(group.id)"
          >
            {{ group.name }}
          </button>
        </nav>

        <div class="min-w-0 flex-1 space-y-5">
          <section v-for="group in groups" :key="group.id" :ref="(el) => setSectionRef(group.id, el as Element | null)">
            <div class="mb-2 flex items-center gap-2 px-0.5">
              <h2 class="text-[15px] font-bold">{{ group.name }}</h2>
              <span class="text-[11px] text-[var(--c-muted)]">{{ group.items.length }} 道</span>
            </div>
            <div class="space-y-2.5">
              <MenuItemCard
                v-for="item in group.items"
                :key="item.storeGoodsId"
                :item="item"
                variant="tile"
                :adding="addingIds.has(item.storeGoodsId)"
                :disabled="!canOrder"
                @add="handleItemClick(item)"
              />
            </div>
          </section>
          <p class="pb-4 text-center text-[11px] text-[var(--c-muted)]/70">
            菜品价格以提交订单时为准 · 如有疑问请联系服务员
          </p>
        </div>
      </div>

      <!-- 快捷点单：横向分类锚点 + 横向图文卡 -->
      <template v-else>
        <nav class="no-scrollbar glass-header sticky top-[calc(60px+env(safe-area-inset-top))] z-20 mt-2 flex gap-2 overflow-x-auto px-4 py-2.5">
          <button
            class="press shrink-0 rounded-full px-7 py-2 text-[13px] font-medium"
            :aria-pressed="activeCategory === 'all'"
            :class="
              activeCategory === 'all'
                ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-sm'
                : 'bg-[var(--c-surface)] shadow-sm'
            "
            @click="scrollToCategory('all')"
          >
            全部
          </button>
          <button
            v-for="group in groups"
            :key="group.id"
            class="press shrink-0 rounded-full px-4 py-2 text-[13px] font-medium"
            :aria-pressed="activeCategory === group.id"
            :class="
              activeCategory === group.id
                ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-sm'
                : 'bg-[var(--c-surface)] shadow-sm'
            "
            @click="scrollToCategory(group.id)"
          >
            {{ group.name }}
          </button>
        </nav>

        <div class="space-y-6 px-4 pt-4">
          <section v-for="group in groups" :key="group.id" :ref="(el) => setSectionRef(group.id, el as Element | null)">
            <div class="mb-2.5 flex items-center gap-2 px-1">
              <h2 class="text-[16px] font-bold">{{ group.name }}</h2>
              <span class="text-[11.5px] text-[var(--c-muted)]">{{ group.items.length }} 道</span>
            </div>
            <div class="space-y-2.5">
              <MenuItemCard
                v-for="item in group.items"
                :key="item.storeGoodsId"
                :item="item"
                variant="row"
                :adding="addingIds.has(item.storeGoodsId)"
                :disabled="!canOrder"
                @add="handleItemClick(item)"
              />
            </div>
          </section>

          <p class="pb-4 text-center text-[11.5px] text-[var(--c-muted)]/70">
            菜品价格以提交订单时为准 · 如有疑问请联系服务员
          </p>
        </div>
      </template>
    </template>

    <!-- 底部悬浮购物车栏 -->
    <div
      v-if="menu && session"
      class="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 px-4 pb-3 safe-bottom pointer-events-none"
    >
      <div class="pointer-events-auto">
        <button
          v-if="displayCart && displayCart.itemCount > 0"
          class="press flex w-full items-center gap-3 rounded-full bg-[var(--c-surface)] p-2 pl-4 shadow-2xl ring-1 ring-black/5"
          @click="goCart"
        >
          <div class="relative">
            <span class="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)]">
              <AppIcon name="bag" :size="21" />
            </span>
            <span class="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--c-accent)] px-1 text-[10px] font-bold text-white">
              {{ displayCart.itemCount }}
            </span>
          </div>
          <div class="min-w-0 flex-1 text-left">
            <p class="text-[16px] font-bold leading-none">{{ formatMoney(displayCart.totalAmount) }}</p>
            <p class="mt-1 truncate text-[11px] text-[var(--c-muted)]">
              <template v-if="displayCart.hasUnavailable">有菜品售罄，请到购物车调整</template>
              <template v-else-if="!canOrder">{{ cartDisabledReason }}</template>
              <template v-else>同桌共享购物车 · {{ displayCart.itemCount }} 件</template>
            </p>
          </div>
          <span
            class="flex h-11 shrink-0 items-center gap-1 rounded-full px-5 text-[14px] font-semibold"
            :class="
              canSubmitCart(displayCart) && canOrder
                ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                : 'bg-[var(--c-surface-2)] text-[var(--c-muted)]'
            "
          >
            去购物车
            <AppIcon name="chevron-right" :size="15" />
          </span>
        </button>
        <div
          v-else
          class="flex items-center justify-center rounded-full bg-[var(--c-surface)]/95 px-4 py-3 text-[12px] text-[var(--c-muted)] shadow-lg ring-1 ring-black/5 backdrop-blur"
        >
          {{ canOrder ? '选好菜品后，点击「去购物车」提交订单' : cartDisabledReason }}
        </div>
      </div>
    </div>

    <OptionSheet
      :open="!!sheetItem"
      :item="sheetItem"
      :submitting="sheetSubmitting"
      @close="sheetItem = null"
      @add="handleSheetAdd"
    />
  </div>
</template>
