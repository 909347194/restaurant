<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'
import {
  ConsumerApiError,
  connectConsumerRealtime,
  consumerQueryKeys,
  type ConsumerRealtimeScope,
  type RealtimeConnection,
} from '@restaurant/consumer-core'
import { socketAdapter } from '@/shared/adapters/socket'
import { applyTheme } from '@/shared/theme'
import { useGuestStore } from '@/stores/guest'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { useConsumerQueries } from './useSession'

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const guest = useGuestStore()
const sessionId = computed(() => String(route.params.sessionId ?? ''))
const { token, sessionQuery, session } = useConsumerQueries(sessionId)

const realtimeStatus = ref<'connected' | 'disconnected' | 'reconnecting'>('disconnected')
let connection: RealtimeConnection | null = null
let everDisconnected = false

function startRealtime(): void {
  connection?.disconnect()
  connection = null
  realtimeStatus.value = 'disconnected'
  everDisconnected = false
  if (!token.value || !sessionId.value) return
  connection = connectConsumerRealtime(socketAdapter, token.value, {
    onInvalidate(scopes: ConsumerRealtimeScope[]) {
      for (const scope of scopes) {
        if (scope === 'menu') {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.menu(sessionId.value) })
        } else if (scope === 'cart') {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.cart(sessionId.value) })
        } else {
          void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.session(sessionId.value) })
        }
      }
    },
    onStatus(status) {
      realtimeStatus.value = status
      if (status === 'disconnected' || status === 'reconnecting') everDisconnected = true
      if (status === 'connected' && everDisconnected) {
        everDisconnected = false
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
})

onBeforeUnmount(() => {
  connection?.disconnect()
  connection = null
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
  <div class="min-h-[100dvh] bg-[var(--c-bg)]">
    <!-- 会话加载失败 -->
    <div v-if="sessionQuery.isPending.value && !session" class="px-4 pt-20">
      <div class="skeleton mx-auto h-14 w-14 rounded-2xl" />
      <div class="skeleton mx-auto mt-4 h-5 w-40 rounded" />
      <div class="skeleton mx-auto mt-2 h-3 w-56 rounded" />
      <div class="mt-8 space-y-3">
        <div v-for="i in 4" :key="i" class="skeleton h-24 rounded-3xl" />
      </div>
    </div>

    <div
      v-else-if="sessionQuery.isError.value && !session"
      class="flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center"
    >
      <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
        <AppIcon name="warning" :size="30" />
      </div>
      <p class="mt-4 text-[17px] font-semibold">暂时无法加载本桌信息</p>
      <p class="mt-1 text-[13px] text-[var(--c-muted)]">{{ loadErrorMessage }}</p>
      <div class="mt-6 flex w-full max-w-[260px] flex-col gap-2.5">
        <button
          class="press rounded-full bg-[var(--c-primary)] py-3 text-[14px] font-semibold text-[var(--c-on-primary)]"
          @click="sessionQuery.refetch()"
        >
          重试
        </button>
        <button
          class="press rounded-full bg-[var(--c-surface)] py-2.5 text-[14px] font-medium shadow-sm"
          @click="guest.clearCurrent(); goHome()"
        >
          重新扫码
        </button>
      </div>
    </div>

    <template v-else>
      <!-- 菜单页顶部栏 -->
      <header v-if="isMenu && session" class="glass-header sticky top-0 z-30 px-4 pb-3 pt-2.5 safe-top">
        <div class="flex items-center gap-2.5">
          <button
            class="press flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
            aria-label="返回首页"
            @click="goHome"
          >
            <AppIcon name="arrow-left" :size="18" />
          </button>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <img
                v-if="session.store.logoUrl"
                :src="session.store.logoUrl"
                :alt="session.store.name"
                class="h-5 w-5 shrink-0 rounded-md object-cover"
              />
              <h1 class="truncate text-[15px] font-bold">{{ session.store.name }}</h1>
              <span class="shrink-0 rounded-full bg-[var(--c-primary)] px-2 py-0.5 text-[11px] font-semibold text-[var(--c-on-primary)]">
                {{ session.tableName }}
              </span>
            </div>
            <p class="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--c-muted)]">
              <span>{{ session.partySize }} 人用餐</span>
              <span>·</span>
              <span
                class="inline-flex items-center gap-1"
                :title="realtimeStatus === 'connected' ? '实时同步已连接' : '正在重连'"
              >
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :class="realtimeStatus === 'connected' ? 'bg-emerald-500' : 'bg-amber-400'"
                />
                同桌实时同步
              </span>
            </p>
          </div>
          <button
            class="press flex h-9 items-center gap-1.5 rounded-full bg-[var(--c-surface)] pl-3 pr-2 shadow-sm"
            aria-label="本桌订单"
            @click="goOrders"
          >
            <AppIcon name="receipt" :size="17" />
            <span class="text-[12px] font-medium">订单</span>
            <span
              v-if="session.orders.length > 0"
              class="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--c-primary)] px-1 text-[10px] font-bold text-[var(--c-on-primary)]"
            >
              {{ session.orders.length }}
            </span>
          </button>
          <button
            class="press flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
            aria-label="门店信息"
            @click="goInfo"
          >
            <AppIcon name="info" :size="18" />
          </button>
        </div>
        <div
          v-if="statusNotice"
          class="mt-2.5 flex items-start gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-800"
        >
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span>{{ statusNotice }}</span>
        </div>
      </header>

      <RouterView :key="sessionId" />
    </template>
  </div>
</template>
