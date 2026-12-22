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
import { useGuestChatStore } from '@/stores/guest-chat'
import AppIcon from '@/shared/ui/AppIcon.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import SessionServiceButton from './SessionServiceButton.vue'
import { useConsumerQueries } from './useSession'
import { useServiceCall } from './use-service-call'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const guest = useGuestStore()
/** 代客点单（App 选桌换票进入）时为 true：顾客专属动作（呼叫服务员 / 重新扫码）收敛掉 */
const staffMode = computed(() => guest.staff)
const sessionId = computed(() => String(route.params.sessionId ?? ''))
const { token, sessionQuery, session } = useConsumerQueries(sessionId)
const chatStore = useGuestChatStore()
/** 聊天页自带头部与输入栏，桌会话的状态提示条只在点单相关页面展示 */
const isChat = computed(() => route.name === 'chat')
/** 服务入口：仅顾客、且本桌还在进行/已结账待清台时可呼（代客点单与已结束会话隐藏） */
const serviceVisible = computed(() => {
  const status = session.value?.status
  return !staffMode.value && (status === 'OPEN' || status === 'SETTLED')
})

const realtimeStatus = ref<'connected' | 'disconnected' | 'reconnecting'>('disconnected')
let connection: RealtimeConnection | null = null
const headerRef = ref<HTMLElement | null>(null)
const headerHeight = ref(52)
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
const {
  calling: callingStaff,
  canCall: canCallStaff,
  remaining: callStaffRemaining,
  call: callStaff,
} = useServiceCall(sessionId.value, () => guest.token ?? null)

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
  // 聊天控制器随桌会话启动：进聊天页前就拉好状态，服务入口角标也能实时更新
  const chat = chatStore.ensure(sessionId.value, () => guest.token ?? null)
  void chat.start()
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
      // 首次连接与断线重连只失效点单相关白名单：
      // 不能用 consumerQueryKeys.all —— 会把已关闭会话的聊天消息重新拉一遍（409 错误态闪烁）
      if (status === 'connected') {
        void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId.value) })
        void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId.value) })
        void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId.value) })
        void chat.refreshState()
      }
    },
    onChatMessage(payload) {
      if (payload.sessionId === sessionId.value) chat.onSocketMessage(payload)
    },
    onChatClosed(payload) {
      if (payload.sessionId === sessionId.value) chat.onSocketClosed(payload)
    },
  })
}

function onVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return
  // 回前台同样走白名单，并让聊天补拉一次最新页（重连/切后台期间漏掉的员工回复）
  void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId.value) })
  void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId.value) })
  void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId.value) })
  void chatStore.getController(sessionId.value)?.refreshState()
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
  // 离开桌会话即释放聊天控制器（含已解码图片的 objectURL）
  chatStore.dispose(sessionId.value)
  applyTheme('CLASSIC')
})

const loadErrorMessage = computed(() => {
  const err = sessionQuery.error.value
  if (err instanceof ConsumerApiError) {
    if (err.status === 404 || err.status === 403) {
      return staffMode.value
        ? '本桌会话不存在或已结束，请返回选桌页重新进入'
        : '本桌会话不存在或已结束，请重新扫码'
    }
    if (err.status === 401) {
      return staffMode.value
        ? '本桌点单凭证已过期，请返回选桌页重新进入'
        : '页面已过期，请重新扫描桌台二维码'
    }
    if (err.status === 0) return '网络异常，请检查网络后重试'
  }
  return '请检查网络后重试'
})

const isMenu = computed(() => route.name === 'menu')
const sessionEnded = computed(() => {
  const status = session.value?.status
  return status === 'CLOSED' || status === 'ABANDONED'
})
const statusNotice = computed(() => {
  const s = session.value
  if (!s) return null
  if (s.status === 'SETTLED') {
    return staffMode.value
      ? '本桌已结账待清台；如需加菜请返回选桌页重新开台'
      : '本桌已结账，等待服务员清台；如需加菜请联系服务员'
  }
  if (s.status === 'CLOSED' || s.status === 'ABANDONED') {
    return staffMode.value ? '本次用餐已结束，请返回选桌页' : '本次用餐已结束，请重新扫码开始新的用餐'
  }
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
  if (sessionEnded.value && !staffMode.value) guest.clearCurrent()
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
        <!-- 代客点单（App WebView）没有相机可扫码：回到首页路由，App 检测到离开会话后退出回选桌页 -->
        <button class="btn-secondary" @click="guest.clearCurrent(); goHome()">
          {{ staffMode ? '返回选桌' : '重新扫码' }}
        </button>
      </div>
    </div>

    <template v-else>
      <!-- 菜单页顶部栏（单行）：[门店名·同步状态点→门店信息] [桌号] [人数→改人数] [订单] [呼叫] -->
      <header
        v-if="isMenu && session"
        ref="headerRef"
        class="glass-header session-header sticky top-0 z-30 flex items-center gap-2 px-3 py-2 safe-top"
      >
        <button
          class="press hit-area flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-label="门店信息"
          @click="goInfo"
        >
          <span class="relative shrink-0">
            <img
              v-if="session.store.logoUrl"
              :src="session.store.logoUrl"
              :alt="session.store.name"
              class="h-7 w-7 rounded-[6px] border border-[var(--c-border)] object-cover"
            />
            <span
              v-else
              class="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-primary)]"
            >
              <AppIcon name="store" :size="14" />
            </span>
            <!-- 同桌实时同步状态点：主色=已连接 / 强调色=重连中（原「同桌实时同步」并入角点，不再单独占一行） -->
            <span
              class="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-[var(--c-bg)]"
              :class="realtimeStatus === 'connected' ? 'bg-[var(--c-primary)]' : 'bg-[var(--c-accent)]'"
              :title="realtimeStatus === 'connected' ? '同桌实时同步已连接' : '正在重新连接'"
            />
          </span>
          <span class="type-serif truncate text-[15px] leading-none">{{ session.store.name }}</span>
        </button>
        <span
          class="type-serif shrink-0 rounded-md border border-[var(--c-primary)]/35 px-1.5 py-0.5 text-[12px] font-semibold leading-none text-[var(--c-primary)]"
        >
          {{ session.tableName }}
        </span>
        <button
          v-if="session.status === 'OPEN'"
          class="press hit-area flex shrink-0 items-center gap-0.5 text-[12px] font-medium text-[var(--c-primary)]"
          aria-label="修改用餐人数"
          @click="openPartyEdit"
        >
          {{ session.partySize }}人
          <AppIcon name="chevron-down" :size="11" :stroke-width="2.4" />
        </button>
        <span v-else class="shrink-0 text-[12px] text-[var(--c-muted)]">
          {{ session.partySize }}人
        </span>
        <button
          class="press hit-area icon-btn h-8 gap-1 whitespace-nowrap px-2.5"
          style="width: auto"
          aria-label="本桌订单"
          @click="goOrders"
        >
          <AppIcon name="receipt" :size="15" />
          <span class="text-[12px] font-medium">订单</span>
          <span
            v-if="session.orders.length > 0"
            class="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--c-primary)] px-1 text-[11px] font-semibold leading-none text-[var(--c-on-primary)]"
          >
            {{ session.orders.length }}
          </span>
        </button>
        <SessionServiceButton
          :session-id="sessionId"
          :store-name="session.store.name"
          :table-name="session.tableName"
          :party-size="session.partySize"
          :visible="serviceVisible"
          pill
        />
      </header>

      <!-- 状态与付款提示放在吸顶栏外，随内容滚动，不长期占用首屏高度 -->
      <div
        v-if="!isChat && (statusNotice || payNotice)"
        class="session-notices space-y-2 px-4 pt-2.5"
      >
        <div v-if="statusNotice" class="notice notice-warn">
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">{{ statusNotice }}</span>
          <!-- 代客点单（App WebView）：顾客的「呼叫服务员」没意义，换成回选桌页的出口（App 会接管退出 WebView） -->
          <button
            v-if="staffMode"
            class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px]"
            @click="guest.clearCurrent(); goHome()"
          >
            返回选桌
          </button>
          <button
            v-else-if="sessionEnded"
            class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px]"
            @click="guest.clearCurrent(); goHome()"
          >
            重新扫码
          </button>
          <button
            v-else
            class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px] disabled:opacity-50"
            :disabled="!canCallStaff"
            @click="callStaff"
          >
            {{ callStaffRemaining > 0 ? `${callStaffRemaining}s 后可再呼叫` : callingStaff ? '呼叫中…' : '呼叫服务员' }}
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
