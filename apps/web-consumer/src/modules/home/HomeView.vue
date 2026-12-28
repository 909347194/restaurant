<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { isCredentialExpired } from '@restaurant/consumer-core'
import { consumerApi } from '@/shared/api'
import { applyTheme, themeColor } from '@/shared/theme'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { useGuestStore } from '@/stores/guest'

const router = useRouter()
const guest = useGuestStore()
const route = useRoute()

const keyword = ref('')
const locationState = ref<'idle' | 'locating' | 'located' | 'denied' | 'unavailable'>('idle')

const storesQuery = useQuery({
  queryKey: ['consumer-stores'],
  queryFn: () => consumerApi.listStores(),
  staleTime: 60_000,
})

const stores = computed(() => storesQuery.data.value ?? [])
const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return stores.value
  return stores.value.filter((s) =>
    [s.name, s.address ?? ''].some((text) => text.toLowerCase().includes(q)),
  )
})

const expired = computed(() => route.query.expired === '1')
const hasStoredSession = computed(() =>
  Boolean(guest.sessionId && guest.token && !isCredentialExpired(guest.expiresAt)),
)
// 本地凭证未过期不代表桌会话还开着：清台/撤台后重新打开首页时，向服务端核验一次会话状态
const sessionProbe = useQuery({
  queryKey: computed(() => ['consumer-home-session-probe', guest.sessionId, guest.token]),
  queryFn: () => consumerApi.getSession(guest.token as string),
  enabled: hasStoredSession,
  staleTime: 0,
  retry: false,
})
const hasActiveSession = computed(() => {
  if (!hasStoredSession.value) return false
  const status = sessionProbe.data.value?.status
  return status !== 'CLOSED' && status !== 'ABANDONED'
})
watch(sessionProbe.data, (probe) => {
  if (probe && (probe.status === 'CLOSED' || probe.status === 'ABANDONED')) guest.clearCurrent()
})

function locate(): void {
  if (!('geolocation' in navigator)) {
    locationState.value = 'unavailable'
    return
  }
  locationState.value = 'locating'
  navigator.geolocation.getCurrentPosition(
    () => {
      locationState.value = 'located'
    },
    (err) => {
      locationState.value = err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable'
    },
    { enableHighAccuracy: false, timeout: 8000, maximumAge: 300_000 },
  )
}

const locationText = computed(() => {
  switch (locationState.value) {
    case 'locating':
      return '定位中…'
    case 'located':
      return '已定位'
    case 'denied':
      return '未授权定位'
    case 'unavailable':
      return '定位不可用'
    default:
      return '定位门店'
  }
})

onMounted(() => {
  applyTheme('CLASSIC')
})
</script>

<template>
  <div class="min-h-[100dvh] pb-12">
    <!-- 顶部：定位 + 搜索 -->
    <header class="glass-header sticky top-0 z-20 px-4 pb-3 pt-3 safe-top">
      <div class="flex items-center justify-between">
        <button
          class="press flex items-center gap-1.5 rounded-full border border-[var(--c-border)] bg-[var(--c-surface)]/70 px-3 py-1.5 text-[12px] font-medium tracking-wide"
          @click="locate"
        >
          <AppIcon name="map-pin" :size="14" class="text-[var(--c-accent)]" />
          <span>{{ locationText }}</span>
          <span v-if="locationState === 'located'" class="h-1.5 w-1.5 rounded-full bg-[var(--c-primary)]" />
        </button>
        <span class="text-[11px] tracking-[0.16em] text-[var(--c-muted)]">堂食 · 扫码点单</span>
      </div>

      <div class="mt-3 flex items-center gap-2.5 rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-2.5">
        <AppIcon name="search" :size="17" class="shrink-0 text-[var(--c-muted)]" />
        <input
          v-model="keyword"
          type="search"
          placeholder="搜索门店名称或地址"
          class="min-w-0 flex-1 bg-transparent py-0.5 text-[16px] outline-none"
        />
        <button
          v-if="keyword"
          class="press hit-area flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--c-muted)]"
          aria-label="清空搜索"
          @click="keyword = ''"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>
    </header>

    <!-- 主视觉：纸本食单 -->
    <section class="px-4 pt-5">
      <div class="hero-panel px-6 pb-7 pt-7">
        <span class="hero-watermark" aria-hidden="true">膳</span>
        <div class="relative">
          <p class="eyebrow">Table Dining</p>
          <h1 class="type-serif mt-3 text-[32px] leading-[1.18] tracking-[0.06em]">扫码点单</h1>
          <div class="hero-rule mt-3.5"></div>
          <p class="mt-3.5 max-w-[230px] text-[13px] leading-[1.8] text-[var(--c-on-primary)]/74">
            选择您所在的门店，或扫描桌台二维码，慢慢享用一餐。
          </p>
          <div class="mt-6 flex flex-wrap items-center gap-2.5">
            <button
              class="press inline-flex items-center gap-2 rounded-xl bg-[var(--c-on-primary)] px-4 py-3 text-[13px] font-semibold tracking-[0.06em] text-[var(--c-primary)]"
              @click="router.push('/scan')"
            >
              <AppIcon name="scan" :size="16" />
              扫桌台二维码
            </button>
            <button
              class="press inline-flex items-center gap-2 rounded-xl border border-[var(--c-on-primary)]/40 bg-[var(--c-on-primary)]/10 px-4 py-3 text-[13px] font-semibold tracking-[0.04em] text-[var(--c-on-primary)]"
              @click="router.push('/contact')"
            >
              <AppIcon name="service" :size="16" />
              联系门店
            </button>
          </div>
          <p class="mt-2.5 text-[11px] leading-relaxed text-[var(--c-on-primary)]/64">
            订座 · 包间 · 菜单咨询，可先在线联系门店
          </p>
        </div>
      </div>
    </section>

    <div v-if="expired" class="notice notice-warn mx-4 mt-4">
      <AppIcon name="warning" :size="16" class="mt-0.5 shrink-0" />
      <span>页面已过期或会话已结束，请重新扫描桌台二维码。</span>
    </div>

    <!-- 当前桌会话入口 -->
    <div v-if="hasActiveSession" class="mx-4 mt-4">
      <button
        class="card press flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
        @click="router.push(`/s/${guest.sessionId}/menu`)"
      >
        <div class="flex min-w-0 items-center gap-3">
          <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
            <AppIcon name="receipt" :size="17" />
          </span>
          <div class="min-w-0">
            <p class="type-serif text-[15px] font-semibold tracking-[0.04em]">当前桌台 · 继续点单</p>
            <p class="mt-0.5 truncate text-[12px] text-[var(--c-muted)]">
              已连接本桌会话，可直接查看菜单与购物车
            </p>
          </div>
        </div>
        <AppIcon name="chevron-right" :size="17" class="shrink-0 text-[var(--c-muted)]" />
      </button>
    </div>

    <!-- 门店列表 -->
    <section class="mt-8 px-4">
      <div class="mb-4 flex items-end justify-between px-1">
        <div>
          <p class="eyebrow">Restaurants</p>
          <h2 class="type-serif mt-2 text-[22px] leading-none tracking-[0.05em]">选择门店</h2>
          <p class="mt-2 text-[12px] leading-relaxed text-[var(--c-muted)]">
            {{ locationState === 'located' ? '已获取您的位置，请选择对应门店' : '按门店查找，到店后扫描桌台二维码' }}
          </p>
        </div>
        <span v-if="!storesQuery.isLoading.value" class="shrink-0 pb-0.5 text-[11px] tracking-[0.12em] text-[var(--c-muted)]">
          共 {{ filtered.length }} 家
        </span>
      </div>

      <div v-if="storesQuery.isPending.value" class="space-y-3">
        <div v-for="i in 3" :key="i" class="card flex items-center gap-4 p-4">
          <div class="skeleton h-14 w-14 rounded-xl" />
          <div class="flex-1 space-y-2.5">
            <div class="skeleton h-4 w-1/2 rounded" />
            <div class="skeleton h-3 w-3/4 rounded" />
          </div>
        </div>
      </div>

      <div v-else-if="storesQuery.isError.value" class="card flex flex-col items-center px-5 py-9 text-center">
        <div class="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-primary)]">
          <AppIcon name="warning" :size="21" />
        </div>
        <p class="type-serif mt-4 text-[16px] font-semibold">门店列表加载失败</p>
        <p class="mt-1 text-[12px] text-[var(--c-muted)]">请检查网络后重试</p>
        <button class="btn-primary mt-5 max-w-[160px]" @click="storesQuery.refetch()">重新加载</button>
      </div>

      <div v-else-if="filtered.length === 0" class="card flex flex-col items-center px-5 py-10 text-center">
        <div class="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
          <AppIcon name="store" :size="25" />
        </div>
        <p class="type-serif mt-4 text-[16px] font-semibold">{{ keyword ? '没有匹配的门店' : '暂无开放扫码点单的门店' }}</p>
        <p class="mt-1.5 max-w-[230px] text-[12px] leading-relaxed text-[var(--c-muted)]">
          {{ keyword ? '换个关键词试试，或直接扫描桌台二维码' : '门店开启扫码点单后会显示在这里' }}
        </p>
      </div>

      <div v-else class="space-y-3">
        <button
          v-for="store in filtered"
          :key="store.id"
          class="card press flex w-full items-center gap-4 px-4 py-4 text-left"
          @click="router.push(`/store/${store.id}`)"
        >
          <img
            v-if="store.logoUrl"
            :src="store.logoUrl"
            :alt="store.name"
            class="h-14 w-14 shrink-0 rounded-xl border border-[var(--c-border)] object-cover"
          />
          <div
            v-else
            class="seal-box h-14 w-14 shrink-0 rounded-xl text-[21px]"
            :style="{ color: store.accentColor ?? themeColor(store.themePreset) }"
          >
            {{ store.name.slice(0, 1) }}
          </div>
          <div class="min-w-0 flex-1">
            <p class="text-[10px] font-medium tracking-[0.18em] text-[var(--c-accent)]">
              {{ store.orderingEnabled ? '堂食 · 扫码点单' : '订座 · 联系门店' }}
              <template v-if="store.orderingEnabled && store.inquiryEnabled"> · 可联系门店</template>
            </p>
            <h3 class="type-serif mt-1.5 line-clamp-1 text-[18px] leading-snug">{{ store.name }}</h3>
            <div class="mt-2 space-y-1">
              <p class="flex items-center gap-1.5 text-[12px] text-[var(--c-muted)]">
                <AppIcon name="map-pin" :size="12" class="shrink-0 text-[var(--c-accent)]" />
                <span class="truncate">{{ store.address || '地址待完善' }}</span>
              </p>
              <p v-if="store.businessHours" class="flex items-center gap-1.5 text-[12px] text-[var(--c-muted)]">
                <AppIcon name="clock" :size="12" class="shrink-0 text-[var(--c-accent)]" />
                <span class="tracking-[0.04em]">{{ store.businessHours }}</span>
              </p>
            </div>
          </div>
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-muted)]">
            <AppIcon name="chevron-right" :size="15" />
          </span>
        </button>
      </div>
    </section>

    <footer class="mt-10 px-4">
      <hr class="hairline" />
      <p class="mt-5 text-center text-[11px] tracking-[0.1em] text-[var(--c-muted)]">
        同桌多人可同时点单 · 购物车实时同步
      </p>
    </footer>
  </div>
</template>
