<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'
import {
  aggregateOrderedDishes,
  canSubmitCart,
  consumerErrorMessage,
  consumerQueryKeys,
  formatMoney,
  groupConsumerMenu,
  missingRequiredOptionGroup,
  needsOptionSheet,
  newOpId,
  orderedDishQuantity,
  sessionOrderBlockReason,
  type ConsumerOrderedDish,
} from '@restaurant/consumer-core'
import type { ConsumerCart, ConsumerMenuItem } from '@restaurant/shared'
import { consumerApi, track } from '@/shared/api'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { resolveTemplate } from '@/shared/templates'
import MenuItemCard from './MenuItemCard.vue'
import OptionSheet from './OptionSheet.vue'
import OrderedDishesSheet from './OrderedDishesSheet.vue'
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
  localStorage.getItem(`consumer_announcement:${sessionId}`) === '1',
)
/** 菜单页根节点（读 --consumer-header-height）与吸顶分类栏（算滚动基准线，替代写死的 160/170） */
const menuRootRef = ref<HTMLElement | null>(null)
const navRef = ref<HTMLElement | null>(null)
/** 规格弹层的复点预选（普通点菜为 null） */
const sheetInitial = ref<{ skuId?: string | null; optionIds?: string[]; remark?: string | null } | null>(null)
/** 「本桌已点」抽屉与正在复点的已点行 */
const orderedOpen = ref(false)
const replayingKey = ref<string | null>(null)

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
/** 本桌已点（跨轮次聚合，退菜扣减后）：摘要条份数、本桌已点抽屉与复点共用 */
const orderedDishes = computed(() => aggregateOrderedDishes(session.value?.orders ?? []))
const orderedQuantity = computed(() => orderedDishQuantity(orderedDishes.value))
const orderBlockDetail = computed(() =>
  session.value ? sessionOrderBlockReason(session.value, 'detail') : '',
)

function setSectionRef(id: string, el: Element | null): void {
  if (el instanceof HTMLElement) sectionRefs.set(id, el)
  else sectionRefs.delete(id)
}

/** 吸顶基准线 = 吸顶头部 + 分类栏的底边（不再写死 160/170 魔数，顶部栏改高改矮都自动跟随） */
function stickyAnchorY(): number {
  const nav = navRef.value
  if (nav && !isGroupTemplate.value) return Math.ceil(nav.getBoundingClientRect().bottom)
  const raw = menuRootRef.value
    ? getComputedStyle(menuRootRef.value).getPropertyValue('--consumer-header-height')
    : ''
  const headerHeight = Number.parseFloat(raw)
  return (Number.isFinite(headerHeight) ? headerHeight : 52) + 6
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
    const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - stickyAnchorY() - 8)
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
  const threshold = stickyAnchorY() + 4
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
  localStorage.setItem(`consumer_announcement:${sessionId}`, '1')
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
    sheetInitial.value = null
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
    closeSheet()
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

function closeSheet(): void {
  sheetItem.value = null
  sheetInitial.value = null
}

function openOrderedSheet(): void {
  orderedOpen.value = true
}

function goOrdersFromSheet(): void {
  orderedOpen.value = false
  goOrders()
}

function goCartFromSheet(): void {
  orderedOpen.value = false
  goCart()
}

/**
 * 「再来一份」复点（用餐中加菜）：
 * - 原规格 / 选项 / 备注仍有效 → 直接加入同桌购物车（提交后记为新一轮加菜，后端本来就支持 OPEN 会话多轮下单）；
 * - 规格/选项后来被门店改动 → 打开规格弹层并预选原选择，请顾客确认，不静默改口味；
 * - 已下架 / 售罄 → 抽屉里按钮置灰，不进这里。
 */
async function handleReplay(dish: ConsumerOrderedDish): Promise<void> {
  if (!canOrder.value) {
    toast(cartDisabledReason.value || '当前暂不可点单')
    return
  }
  if (replayingKey.value) return
  const item = dish.storeGoodsId
    ? menu.value?.items.find((it) => it.storeGoodsId === dish.storeGoodsId)
    : undefined
  if (!item) {
    toast('该菜品已下架，看看其他菜品吧')
    return
  }
  if (!item.orderable) {
    toast(item.orderableReason || '该菜品暂不可点')
    return
  }
  const skuValid = item.skus.length === 0 || item.skus.some((sku) => sku.id === dish.skuId)
  const validOptionIds = new Set(
    item.optionGroups.flatMap((group) => group.options.map((option) => option.id)),
  )
  const keptOptionIds = dish.optionIds.filter((id) => validOptionIds.has(id))
  const optionsValid = keptOptionIds.length === dish.optionIds.length
  const requiredOk = missingRequiredOptionGroup(item, keptOptionIds) === null
  if (needsOptionSheet(item) && (!skuValid || !optionsValid || !requiredOk)) {
    orderedOpen.value = false
    sheetInitial.value = { skuId: dish.skuId, optionIds: dish.optionIds, remark: dish.remark }
    sheetItem.value = item
    toast('该菜品的规格/选项有变化，请确认后再加入')
    return
  }
  const skuId =
    item.skus.length === 0
      ? undefined
      : dish.skuId && skuValid
        ? dish.skuId
        : item.skus[0]!.id
  const payload = {
    storeGoodsId: item.storeGoodsId,
    ...(skuId ? { skuId } : {}),
    ...(keptOptionIds.length > 0 ? { optionIds: keptOptionIds } : {}),
    quantity: 1,
    ...(dish.remark ? { remark: dish.remark } : {}),
  }
  const opKey = addPayloadKey(payload)
  replayingKey.value = dish.key
  try {
    const next = await consumerApi.addCartItem(token.value, {
      opId: retryableAddOpId(opKey),
      ...payload,
    })
    markAddSucceeded(opKey)
    setCartCache(next)
    track(
      'cart_item_added',
      { storeGoodsId: item.storeGoodsId, quantity: 1, hasOptions: false, replay: true },
      token.value,
    )
    toast(`已加入购物车：${dish.name}`, 'success')
  } catch (err) {
    toast(consumerErrorMessage(undefined, err instanceof Error ? err.message : undefined), 'error')
    void cartQuery.refetch()
    void menuQuery.refetch()
  } finally {
    replayingKey.value = null
  }
}

</script>

<template>
  <div ref="menuRootRef" class="pb-32">
    <!-- 公告 -->
    <div
      v-if="session?.settings.announcement && !announcementDismissed"
      class="mx-4 mt-3 flex items-start gap-2.5 border-y border-[var(--c-border)] py-2.5 text-[13px] leading-relaxed text-[var(--c-text)]"
    >
      <AppIcon name="sparkle" :size="15" class="mt-0.5 shrink-0 text-[var(--c-accent)]" />
      <p class="line-clamp-2 flex-1 tracking-[0.02em]">{{ session.settings.announcement }}</p>
      <button class="press hit-area shrink-0 text-[var(--c-muted)]" aria-label="关闭公告" @click="dismissAnnouncement">
        <AppIcon name="close" :size="14" />
      </button>
    </div>

    <div data-menu-top />

    <!-- 已点摘要条（单行）：用餐中查看已点 / 一键「再来一份」加菜 -->
    <button
      v-if="session && orderedQuantity > 0"
      class="press mx-4 mt-2.5 flex w-[calc(100%-32px)] items-center gap-2.5 rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-2 text-left"
      aria-label="本桌已点，再来一份"
      @click="openOrderedSheet"
    >
      <AppIcon name="receipt" :size="14" class="shrink-0 text-[var(--c-primary)]" />
      <span class="min-w-0 flex-1 truncate text-[12px] tracking-[0.02em] text-[var(--c-muted)]">
        <b class="font-semibold text-[var(--c-text)]">已点 {{ orderedQuantity }} 份</b>
        <template v-if="session.totals.unpaidAmount > 0">
          · 待付 {{ formatMoney(session.totals.unpaidAmount) }}
        </template>
        <template v-else> · 合计 {{ formatMoney(session.totals.netAmount) }}</template>
      </span>
      <span class="flex shrink-0 items-center gap-0.5 text-[12px] font-semibold text-[var(--c-primary)]">
        再来一份
        <AppIcon name="chevron-right" :size="12" />
      </span>
    </button>

    <!-- 加载 -->
    <div v-if="menuQuery.isPending.value && !menu" class="px-4 pt-4">
      <div class="flex gap-2">
        <div v-for="i in 4" :key="i" class="skeleton h-8 w-16 rounded-full" />
      </div>
      <div class="mt-5 space-y-3">
        <div v-for="i in 4" :key="i" class="card flex gap-3.5 p-3.5">
          <div class="skeleton h-[88px] w-[88px] rounded-xl" />
          <div class="flex-1 space-y-2.5 py-1">
            <div class="skeleton h-4 w-1/2 rounded" />
            <div class="skeleton h-3 w-4/5 rounded" />
            <div class="skeleton h-4 w-16 rounded" />
          </div>
        </div>
      </div>
    </div>

    <!-- 错误 -->
    <div v-else-if="menuQuery.isError.value && !menu" class="flex flex-col items-center px-6 pt-20 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-primary)]">
        <AppIcon name="warning" :size="28" />
      </div>
      <p class="type-serif mt-4 text-[17px] font-semibold">菜单加载失败</p>
      <p class="mt-1.5 text-[13px] text-[var(--c-muted)]">请检查网络后重试</p>
      <button class="btn-primary mt-5 max-w-[170px]" @click="menuQuery.refetch()">重新加载</button>
    </div>

    <!-- 空菜单 -->
    <div v-else-if="menu && menu.items.length === 0" class="flex flex-col items-center px-6 pt-24 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
        <AppIcon name="store" :size="28" />
      </div>
      <p class="type-serif mt-4 text-[17px] font-semibold">门店暂未上架菜品</p>
      <p class="mt-1.5 text-[13px] text-[var(--c-muted)]">请联系服务员获取纸质菜单</p>
    </div>

    <template v-else-if="menu">
      <!-- 聚餐模板：主视觉条 -->
      <div v-if="isGroupTemplate" class="hero-panel mx-4 mt-3 px-5 py-4">
        <span class="hero-watermark" style="right: 12px; bottom: -22px; font-size: 94px" aria-hidden="true">聚</span>
        <div class="relative flex items-center gap-3.5">
          <span class="type-serif flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--c-accent)]/55 text-[16px] text-[var(--c-accent)]">
            席
          </span>
          <div class="min-w-0">
            <p class="eyebrow">Gathering Menu</p>
            <p class="type-serif mt-1.5 truncate text-[19px] leading-tight">{{ storeHeroTitle || template.bannerTitle }}</p>
            <p class="mt-1.5 text-[11px] tracking-[0.06em] text-[var(--c-on-primary)]/68">
              左侧选分类，右侧看菜品 · 同桌购物车实时同步
            </p>
          </div>
        </div>
      </div>

      <!-- 聚餐模板：左侧分类栏 + 大图菜品卡 -->
      <div v-if="isGroupTemplate" class="flex items-start gap-3 px-4 pt-4">
        <nav
          class="no-scrollbar sticky top-[var(--consumer-header-height)] z-20 flex max-h-[calc(100dvh-150px)] w-[80px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-[var(--c-border)] pr-2.5"
        >
          <button
            class="press cat-rail-btn line-clamp-2 break-words"
            :aria-pressed="activeCategory === 'all'"
            @click="scrollToCategory('all')"
          >
            全部
          </button>
          <button
            v-for="group in groups"
            :key="group.id"
            class="press cat-rail-btn line-clamp-2 break-words"
            :aria-pressed="activeCategory === group.id"
            @click="scrollToCategory(group.id)"
          >
            {{ group.name }}
          </button>
        </nav>

        <div class="min-w-0 flex-1 space-y-6 pb-2">
          <section v-for="group in groups" :key="group.id" :ref="(el) => setSectionRef(group.id, el as Element | null)">
            <div class="mb-3 flex items-center gap-2.5">
              <h2 class="menu-section-title">{{ group.name }}</h2>
              <span class="menu-section-rule"></span>
              <span class="menu-section-count">{{ group.items.length }} 道</span>
            </div>
            <div class="space-y-3">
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
          <p class="pb-4 pt-1 text-center text-[11px] leading-relaxed tracking-[0.04em] text-[var(--c-muted)]">
            菜品价格以提交订单时为准 · 如有疑问请联系服务员
          </p>
        </div>
      </div>

      <!-- 快捷点单：横向分类锚点 + 横向图文卡 -->
      <template v-else>
        <nav ref="navRef" class="no-scrollbar glass-header sticky top-[var(--consumer-header-height)] z-20 mt-1 flex gap-2 overflow-x-auto px-4 py-2.5">
          <button
            class="press cat-pill"
            :aria-pressed="activeCategory === 'all'"
            @click="scrollToCategory('all')"
          >
            全部
          </button>
          <button
            v-for="group in groups"
            :key="group.id"
            class="press cat-pill"
            :aria-pressed="activeCategory === group.id"
            @click="scrollToCategory(group.id)"
          >
            {{ group.name }}
          </button>
        </nav>

        <div class="space-y-7 px-4 pt-5">
          <section v-for="group in groups" :key="group.id" :ref="(el) => setSectionRef(group.id, el as Element | null)">
            <div class="mb-3 flex items-center gap-2.5">
              <h2 class="menu-section-title">{{ group.name }}</h2>
              <span class="menu-section-rule"></span>
              <span class="menu-section-count">{{ group.items.length }} 道</span>
            </div>
            <div class="space-y-3">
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

          <p class="pb-4 pt-1 text-center text-[11px] leading-relaxed tracking-[0.04em] text-[var(--c-muted)]">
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
          class="press cart-float"
          @click="goCart"
        >
          <div class="relative">
            <span class="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--c-on-primary)]/25 bg-[var(--c-on-primary)]/10 text-[var(--c-on-primary)]">
              <AppIcon name="bag" :size="19" />
            </span>
            <span class="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--c-on-primary)] px-1 text-[11px] font-semibold leading-none text-[var(--c-primary)]">
              {{ displayCart.itemCount }}
            </span>
          </div>
          <div class="min-w-0 flex-1 text-left">
            <p class="type-serif text-[18px] font-semibold leading-none tracking-[0.02em]">{{ formatMoney(displayCart.totalAmount) }}</p>
            <p class="mt-1.5 truncate text-[11px] tracking-[0.03em] text-[var(--c-on-primary)]/64">
              <template v-if="displayCart.hasUnavailable">有菜品售罄，请到购物车调整</template>
              <template v-else-if="!canOrder">{{ cartDisabledReason }}</template>
              <template v-else>同桌共享购物车 · {{ displayCart.itemCount }} 件</template>
            </p>
          </div>
          <span
            class="cart-float-cta"
            :data-disabled="!(canSubmitCart(displayCart) && canOrder)"
          >
            去购物车
            <AppIcon name="chevron-right" :size="14" />
          </span>
        </button>
        <div v-else class="flex justify-center">
          <p class="rounded-full border border-[var(--c-border)] bg-[var(--c-bg)]/88 px-4 py-1.5 text-[11px] tracking-[0.04em] text-[var(--c-muted)] backdrop-blur">
            {{ canOrder ? '选好菜品后，点击「去购物车」提交订单' : cartDisabledReason }}
          </p>
        </div>
      </div>
    </div>

    <!-- 本桌已点（用餐中加菜：查看已点 + 一键复点） -->
    <OrderedDishesSheet
      :open="orderedOpen"
      :dishes="orderedDishes"
      :menu-items="menu?.items ?? []"
      :can-order="canOrder"
      :block-reason="orderBlockDetail"
      :cart-count="displayCart?.itemCount ?? 0"
      :cart-amount="displayCart?.totalAmount ?? 0"
      :replaying-key="replayingKey"
      @close="orderedOpen = false"
      @replay="handleReplay"
      @go-cart="goCartFromSheet"
      @go-orders="goOrdersFromSheet"
    />

    <OptionSheet
      :open="!!sheetItem"
      :item="sheetItem"
      :initial="sheetInitial"
      :submitting="sheetSubmitting"
      @close="closeSheet"
      @add="handleSheetAdd"
    />
  </div>
</template>
