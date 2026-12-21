<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'
import {
  ConsumerApiError,
  connectConsumerRealtime,
  consumerErrorMessage,
  consumerQueryKeys,
  consumerRealtimeNotice,
  orderTimingNotice,
  type ConsumerRealtimeScope,
  type RealtimeConnection,
} from '@restaurant/consumer-core'
import { TABLE_SESSION_PARTY_SIZE_MAX } from '@restaurant/shared/constants'
import { consumerApi, track } from '@/shared/api'
import { socketAdapter } from '@/shared/adapters/socket'
import { applyTheme } from '@/shared/theme'
import { toast } from '@/shared/ui/toast'
import { useGuestStore } from '@/stores/guest'
import AppIcon from '@/shared/ui/AppIcon.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import { useConsumerQueries } from './useSession'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const guest = useGuestStore()
const sessionId = computed(() => String(route.params.sessionId ?? ''))
const { token, sessionQuery, session } = useConsumerQueries(sessionId)

const realtimeStatus = ref<'connected' | 'disconnected' | 'reconnecting'>('disconnected')
let connection: RealtimeConnection | null = null
const headerRef = ref<HTMLElement | null>(null)
const headerHeight = ref(98)
let headerObserver: ResizeObserver | null = null

async function measureHeader(): Promise<void> {
  await nextTick()
  const el = headerRef.value
  if (!el) {
    headerObserver?.disconnect()
    headerObserver = null
    return
  }
  headerHeight.value = el.offsetHeight
  if (!headerObserver) {
    headerObserver = new ResizeObserver(() => {
      if (headerRef.value) headerHeight.value = headerRef.value.offsetHeight
    })
    headerObserver.observe(el)
  }
}
const callingStaff = ref(false)
let callStaffInFlight = false

const partyEditOpen = ref(false)
const partySizeDraft = ref(2)
const partyCustom = ref('')
const useCustomParty = ref(false)
const partySaving = ref(false)
let partySavingInFlight = false
const quickPartySizes = [1, 2, 3, 4, 5, 6, 8, 10, 12]
const effectivePartyDraft = computed(() => {
  if (!useCustomParty.value) return partySizeDraft.value
  const n = Number(partyCustom.value)
  if (!Number.isInteger(n) || n < 1 || n > TABLE_SESSION_PARTY_SIZE_MAX) return null
  return n
})
const partyCustomInvalid = computed(() => {
  if (!useCustomParty.value || !partyCustom.value.trim()) return false
  return effectivePartyDraft.value === null
})

async function callStaff(): Promise<void> {
  if (callStaffInFlight || !token.value || !sessionId.value) return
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

function openPartyEdit(): void {
  if (!session.value || session.value.status !== 'OPEN') return
  partySizeDraft.value = session.value.partySize
  partyCustom.value = ''
  useCustomParty.value = false
  partyEditOpen.value = true
}

async function savePartySize(): Promise<void> {
  const size = effectivePartyDraft.value
  if (!size || partySavingInFlight || !token.value || !sessionId.value) return
  partySavingInFlight = true
  partySaving.value = true
  try {
    const next = await consumerApi.updatePartySize(token.value, { partySize: size })
    queryClient.setQueryData(consumerQueryKeys.session(sessionId.value), next)
    partyEditOpen.value = false
    toast('用餐人数已更新', 'success')
    track('party_size_updated', { partySize: size }, token.value)
  } catch (err) {
    toast(consumerErrorMessage(undefined, err instanceof Error ? err.message : undefined), 'error')
    void sessionQuery.refetch()
  } finally {
    partySavingInFlight = false
    partySaving.value = false
  }
}

function startRealtime(): void {
  connection?.disconnect()
  connection = null
  realtimeStatus.value = 'disconnected'
  if (!token.value || !sessionId.value) return
  connection = connectConsumerRealtime(socketAdapter, token.value, {
    onInvalidate(scopes: ConsumerRealtimeScope[], event: string, payload: unknown) {
      for (const scope of scopes) {
        if (scope === 'menu') {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId.value) })
        } else if (scope === 'cart') {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId.value) })
        } else {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId.value) })
        }
      }
      const notice = consumerRealtimeNotice(event, payload, guest.guestId)
      if (notice) toast(notice)
    },
    onStatus(status) {
      realtimeStatus.value = status
      // 首次连接与断线重连都全量失效：覆盖首次连接前/断线期间漏掉的事件
      if (status === 'connected') {
        void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId.value) })
      }
    },
  })
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId.value) })
  }
}

watch(
  () => session.value?.store,
  (store) => {
    applyTheme(store ?? 'CLASSIC')
  },
  { immediate: true },
)

watch([token, sessionId], () => startRealtime())

onMounted(() => {
  startRealtime()
  document.addEventListener('visibilitychange', onVisibilityChange)
  void measureHeader()
})

onBeforeUnmount(() => {
  connection?.disconnect()
  connection = null
  headerObserver?.disconnect()
  headerObserver = null
  document.removeEventListener('visibilitychange', onVisibilityChange)
  applyTheme('CLASSIC')
})

const loadErrorMessage = computed(() => {
  const err = sessionQuery.error.value
  if (err instanceof ConsumerApiError) {
    if (err.status === 404 || err.status === 403) return '本桌会话不存在或已结束，请重新扫码'
    if (err.status === 401) return '页面已过期，请重新扫描桌台二维码'
    if (err.status === 0) return '网络异常，请检查网络后重试'
  }
  return '请检查网络后重试'
})

const isMenu = computed(() => route.name === 'menu')
const statusNotice = computed(() => {
  const s = session.value
  if (!s) return null
  if (s.status === 'SETTLED') return '本桌已结账，等待服务员清台；如需加菜请联系服务员'
  if (s.status === 'CLOSED' || s.status === 'ABANDONED') return '本次用餐已结束，请重新扫码开始新的用餐'
  if (!s.settings.acceptingOrders) return '本店暂时停止接单，可先浏览菜单和已下单内容'
  return null
})
const payNotice = computed(() =>
  session.value?.status === 'OPEN' ? orderTimingNotice(session.value.settings.orderTiming) : null,
)
watch([session, isMenu], () => {
  void measureHeader()
})

function goHome(): void {
  applyTheme('CLASSIC')
  void router.push('/')
}

function goOrders(): void {
  void router.push(`/s/${sessionId.value}/orders`)
}

function goInfo(): void {
  void router.push(`/s/${sessionId.value}/info`)
}
</script>

<template>
  <div
    class="min-h-[100dvh] bg-[var(--c-bg)]"
    :style="{ '--consumer-header-height': `${headerHeight}px` }"
  >
    <!-- 会话加载失败 -->
    <div v-if="sessionQuery.isPending.value && !session" class="px-4 pt-20">
      <div class="skeleton mx-auto h-14 w-14 rounded-2xl" />
      <div class="skeleton mx-auto mt-4 h-5 w-40 rounded" />
      <div class="skeleton mx-auto mt-2 h-3 w-56 rounded" />
      <div class="mt-8 space-y-3">
        <div v-for="i in 4" :key="i" class="skeleton h-24 rounded-2xl" />
      </div>
    </div>

    <div
      v-else-if="sessionQuery.isError.value && !session"
      class="flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center"
    >
      <div class="flex h-16 w-16 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-primary)]">
        <AppIcon name="warning" :size="28" />
      </div>
      <p class="type-serif mt-5 text-[18px] font-semibold">暂时无法加载本桌信息</p>
      <p class="mt-1.5 text-[13px] text-[var(--c-muted)]">{{ loadErrorMessage }}</p>
      <div class="mt-7 flex w-full max-w-[260px] flex-col gap-2.5">
        <button class="btn-primary" @click="sessionQuery.refetch()">重试</button>
        <button class="btn-secondary" @click="guest.clearCurrent(); goHome()">重新扫码</button>
      </div>
    </div>

    <template v-else>
      <!-- 菜单页顶部栏：门店 / 桌台 / 订单 + 人数 / 同步 / 呼叫 -->
      <header
        v-if="isMenu && session"
        ref="headerRef"
        class="glass-header sticky top-0 z-30 px-4 pb-2.5 pt-2.5 safe-top"
      >
        <div class="flex items-center gap-2.5">
          <button
            class="press hit-area icon-btn h-9 w-9"
            aria-label="返回首页"
            @click="goHome"
          >
            <AppIcon name="arrow-left" :size="17" />
          </button>
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <img
              v-if="session.store.logoUrl"
              :src="session.store.logoUrl"
              :alt="session.store.name"
              class="h-5 w-5 shrink-0 rounded-[5px] border border-[var(--c-border)] object-cover"
            />
            <h1 class="type-serif truncate text-[16px] leading-none">{{ session.store.name }}</h1>
            <span
              class="type-serif shrink-0 rounded-md border border-[var(--c-primary)]/35 px-1.5 py-0.5 text-[12px] font-semibold leading-none text-[var(--c-primary)]"
            >
              {{ session.tableName }}
            </span>
          </div>
          <button
            class="press hit-area icon-btn h-9 shrink-0 gap-1.5 whitespace-nowrap px-3"
            style="width: auto"
            aria-label="本桌订单"
            @click="goOrders"
          >
            <AppIcon name="receipt" :size="16" />
            <span class="text-[12px] font-medium tracking-wide">订单</span>
            <span
              v-if="session.orders.length > 0"
              class="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--c-primary)] px-1 text-[11px] font-semibold leading-none text-[var(--c-on-primary)]"
            >
              {{ session.orders.length }}
            </span>
          </button>
        </div>
        <div class="mt-2 flex items-center justify-between gap-2 border-t border-[var(--c-border)]/70 pt-2">
          <div class="flex min-w-0 items-center gap-2.5 text-[12px] text-[var(--c-muted)]">
            <button
              v-if="session.status === 'OPEN'"
              class="press inline-flex min-h-7 items-center font-medium text-[var(--c-primary)] underline decoration-[var(--c-accent)] decoration-dotted underline-offset-4"
              aria-label="修改用餐人数"
              @click="openPartyEdit"
            >
              {{ session.partySize }} 人用餐 · 修改
            </button>
            <span v-else class="inline-flex min-h-7 items-center">{{ session.partySize }} 人用餐</span>
            <span class="h-3 w-px bg-[var(--c-border)]" aria-hidden="true"></span>
            <span
              class="inline-flex min-h-7 items-center gap-1.5"
              :title="realtimeStatus === 'connected' ? '实时同步已连接' : '正在重连'"
            >
              <span
                class="h-1.5 w-1.5 rounded-full"
                :class="realtimeStatus === 'connected' ? 'bg-[var(--c-primary)]' : 'bg-[var(--c-accent)]'"
              />
              同桌实时同步
            </span>
          </div>
          <div class="flex shrink-0 items-center gap-1.5">
            <button
              class="press flex h-8 items-center gap-1 rounded-full border border-[var(--c-border)] px-2.5 text-[12px] font-medium text-[var(--c-primary)] disabled:opacity-50"
              :disabled="callingStaff"
              @click="callStaff"
            >
              <AppIcon name="phone" :size="13" />
              {{ callingStaff ? '呼叫中' : '呼叫' }}
            </button>
            <button
              class="press hit-area icon-btn h-8 w-8"
              aria-label="门店信息"
              @click="goInfo"
            >
              <AppIcon name="info" :size="15" />
            </button>
          </div>
        </div>
      </header>

      <!-- 状态与付款提示放在吸顶栏外，随内容滚动，不长期占用首屏高度 -->
      <div v-if="statusNotice || payNotice" class="space-y-2 px-4 pt-2.5">
        <div v-if="statusNotice" class="notice notice-warn">
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">{{ statusNotice }}</span>
          <button
            class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px] disabled:opacity-50"
            :disabled="callingStaff"
            @click="callStaff"
          >
            {{ callingStaff ? '呼叫中…' : '呼叫服务员' }}
          </button>
        </div>
        <div v-if="payNotice" class="notice notice-warn">
          <AppIcon name="clock" :size="15" class="mt-0.5 shrink-0" />
          <span>{{ payNotice }}</span>
        </div>
      </div>

      <RouterView :key="sessionId" />
    </template>

    <!-- 修改用餐人数（同桌共享，修改后同步给同桌所有人） -->
    <BottomSheet :open="partyEditOpen" title="修改用餐人数" @close="partyEditOpen = false">
      <div class="px-5 pb-5 pt-3">
        <p class="text-[13px] leading-relaxed text-[var(--c-muted)]">
          人数用于门店准备餐具，修改后同桌伙伴会实时看到。
        </p>
        <div class="mt-4 grid grid-cols-4 gap-2.5">
          <button
            v-for="size in quickPartySizes"
            :key="size"
            class="press type-serif flex h-12 items-center justify-center rounded-xl border text-[16px] font-semibold"
            :class="
              !useCustomParty && partySizeDraft === size
                ? 'border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                : 'border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]'
            "
            @click="
              useCustomParty = false;
              partySizeDraft = size
            "
          >
            {{ size }}人
          </button>
          <button
            class="press col-span-4 flex h-10 items-center justify-center rounded-xl border text-[13px] font-medium"
            :class="
              useCustomParty
                ? 'border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                : 'border-[var(--c-border)] bg-[var(--c-surface)]'
            "
            @click="useCustomParty = true"
          >
            其他人数
          </button>
        </div>
        <div v-if="useCustomParty" class="mt-3">
          <div class="flex items-center gap-2">
            <input
              v-model="partyCustom"
              type="number"
              inputmode="numeric"
              min="1"
              :max="TABLE_SESSION_PARTY_SIZE_MAX"
              placeholder="输入人数"
              :aria-invalid="partyCustomInvalid"
              class="field"
              :class="partyCustomInvalid ? 'border-[#b54737] ring-2 ring-[#b54737]/15' : ''"
            />
            <span class="shrink-0 text-[12px] text-[var(--c-muted)]">最多 {{ TABLE_SESSION_PARTY_SIZE_MAX }} 人</span>
          </div>
          <p
            class="mt-1.5 text-[12px]"
            :class="partyCustomInvalid ? 'text-[#8a3328]' : 'text-[var(--c-muted)]'"
          >
            请输入 1–{{ TABLE_SESSION_PARTY_SIZE_MAX }} 的整数{{ partyCustomInvalid ? '（不能为空、超出范围或非整数）' : '' }}
          </p>
        </div>
        <div class="mt-5 grid grid-cols-2 gap-2.5">
          <button class="press btn-secondary" @click="partyEditOpen = false">取消</button>
          <button
            class="press btn-primary"
            :disabled="partySaving || effectivePartyDraft === null"
            @click="savePartySize"
          >
            {{ partySaving ? '保存中…' : '保存人数' }}
          </button>
        </div>
      </div>
    </BottomSheet>
  </div>
</template>
