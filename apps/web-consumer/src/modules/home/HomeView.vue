<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { CONSUMER_THEME_PRESET_LABELS } from '@restaurant/shared/constants'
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
const hasActiveSession = computed(() =>
  Boolean(guest.sessionId && guest.token && !isCredentialExpired(guest.expiresAt)),
)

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
  <div class="min-h-[100dvh] pb-10">
    <!-- 顶部：定位 + 手动搜索 -->
    <header class="glass-header sticky top-0 z-20 px-4 pb-3 pt-3 safe-top">
      <div class="flex items-center justify-between">
        <button
          class="press flex items-center gap-1.5 rounded-full bg-[var(--c-surface)] px-3 py-1.5 text-[13px] font-medium shadow-sm"
          @click="locate"
        >
          <AppIcon name="map-pin" :size="15" class="text-[var(--c-primary)]" />
          <span>{{ locationText }}</span>
          <span v-if="locationState === 'located'" class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        </button>
        <span class="text-[12px] text-[var(--c-muted)]">多门店 · 扫码点单</span>
      </div>

      <div class="mt-3 flex items-center gap-2 rounded-2xl bg-[var(--c-surface)] px-3.5 py-2 shadow-sm">
        <AppIcon name="search" :size="18" class="shrink-0 text-[var(--c-muted)]" />
        <input
          v-model="keyword"
          type="search"
          placeholder="搜索门店名称或地址"
          class="min-w-0 flex-1 bg-transparent py-1 text-[16px] outline-none"
        />
        <button
          v-if="keyword"
          class="press hit-area flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--c-muted)]"
          aria-label="清空搜索"
          @click="keyword = ''"
        >
          <AppIcon name="close" :size="16" />
        </button>
      </div>
    </header>

    <!-- 品牌头图（轻量茶饮/咖啡小程序风格） -->
    <section class="px-4 pt-4">
      <div
        class="relative overflow-hidden rounded-[28px] px-6 pb-7 pt-8"
        style="background: linear-gradient(145deg, var(--c-hero-from), var(--c-hero-to))"
      >
        <div class="absolute -right-8 -top-10 h-36 w-36 rounded-full bg-white/35 blur-sm" />
        <div class="absolute -bottom-14 -left-8 h-32 w-32 rounded-full bg-white/25" />
        <div class="relative">
          <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-lg">
            <AppIcon name="scan" :size="24" />
          </div>
          <h1 class="mt-5 text-[28px] font-bold leading-tight tracking-tight">扫码点单</h1>
          <p class="mt-2 max-w-[250px] text-[14px] leading-relaxed text-[var(--c-text)]">
            选择您所在的门店，或直接扫描桌台上的二维码，开始自助点餐
          </p>
          <button
            class="press mt-5 inline-flex items-center gap-2 rounded-full bg-[var(--c-primary)] px-4 py-2.5 text-[14px] font-semibold text-[var(--c-on-primary)] shadow-lg"
            @click="router.push('/scan')"
          >
            <AppIcon name="scan" :size="17" />
            扫桌台二维码
          </button>
        </div>
      </div>
    </section>

    <div v-if="expired" class="mx-4 mt-4 flex items-start gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-[13px] text-amber-800">
      <AppIcon name="warning" :size="18" class="mt-0.5 shrink-0" />
      <span>页面已过期或会话已结束，请重新扫描桌台二维码。</span>
    </div>

    <!-- 当前桌会话入口（与小程序首页一致：有会话可快速回到本桌菜单） -->
    <div v-if="hasActiveSession" class="mx-4 mt-4">
      <button
        class="card press flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
        @click="router.push(`/s/${guest.sessionId}/menu`)"
      >
        <div class="min-w-0">
          <p class="text-[14px] font-semibold">当前桌台 · 继续点单</p>
          <p class="mt-0.5 text-[12px] text-[var(--c-muted)]">
            已连接本桌会话，可直接查看菜单与购物车
          </p>
        </div>
        <AppIcon name="chevron-right" :size="17" class="shrink-0 text-[var(--c-muted)]" />
      </button>
    </div>

    <!-- 门店列表 -->
    <section class="mt-6 px-4">
      <div class="mb-3 flex items-end justify-between px-1">
        <div>
          <h2 class="text-[18px] font-bold">选择门店</h2>
          <p class="mt-0.5 text-[12px] text-[var(--c-muted)]">
            {{ locationState === 'located' ? '已获取您的位置，请选择对应门店' : '按品牌 / 门店查找，到店后扫码点单' }}
          </p>
        </div>
        <span v-if="!storesQuery.isLoading.value" class="text-[12px] text-[var(--c-muted)]">
          共 {{ filtered.length }} 家
        </span>
      </div>

      <div v-if="storesQuery.isPending.value" class="space-y-3">
        <div v-for="i in 3" :key="i" class="card flex items-center gap-3 p-4">
          <div class="skeleton h-14 w-14 rounded-2xl" />
          <div class="flex-1 space-y-2">
            <div class="skeleton h-4 w-1/2 rounded" />
            <div class="skeleton h-3 w-3/4 rounded" />
          </div>
        </div>
      </div>

      <div v-else-if="storesQuery.isError.value" class="card flex flex-col items-center px-5 py-8 text-center">
        <div class="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
          <AppIcon name="warning" :size="22" />
        </div>
        <p class="mt-3 text-[15px] font-semibold">门店列表加载失败</p>
        <p class="mt-1 text-[13px] text-[var(--c-muted)]">请检查网络后重试</p>
        <button
          class="press mt-4 rounded-full bg-[var(--c-primary)] px-5 py-2 text-[13px] font-semibold text-[var(--c-on-primary)]"
          @click="storesQuery.refetch()"
        >
          重新加载
        </button>
      </div>

      <div v-else-if="filtered.length === 0" class="card flex flex-col items-center px-5 py-10 text-center">
        <div class="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
          <AppIcon name="store" :size="26" />
        </div>
        <p class="mt-3 text-[15px] font-semibold">{{ keyword ? '没有匹配的门店' : '暂无开放扫码点单的门店' }}</p>
        <p class="mt-1 text-[13px] leading-relaxed text-[var(--c-muted)]">
          {{ keyword ? '换个关键词试试，或直接扫描桌台二维码' : '门店开启扫码点单后会显示在这里' }}
        </p>
      </div>

      <div v-else class="space-y-3">
        <button
          v-for="store in filtered"
          :key="store.id"
          class="card press flex w-full items-center gap-3.5 p-4 text-left"
          @click="router.push(`/store/${store.id}`)"
        >
          <img
            v-if="store.logoUrl"
            :src="store.logoUrl"
            :alt="store.name"
            class="h-14 w-14 shrink-0 rounded-2xl object-cover shadow-sm"
          />
          <div
            v-else
            class="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-[20px] font-bold text-white shadow-sm"
            :style="{ background: store.accentColor ?? themeColor(store.themePreset) }"
          >
            {{ store.name.slice(0, 1) }}
          </div>
          <div class="min-w-0 flex-1">
            <h3 class="line-clamp-2 text-[16px] font-semibold leading-snug">{{ store.name }}</h3>
            <span
              class="mt-1 inline-block rounded-full px-2 py-0.5 text-[12px] font-medium"
              :style="{ color: themeColor(store.themePreset), background: `${themeColor(store.themePreset)}18` }"
            >
              {{ CONSUMER_THEME_PRESET_LABELS[store.themePreset] }}
            </span>
            <p class="mt-1 flex items-center gap-1 truncate text-[12px] text-[var(--c-muted)]">
              <AppIcon name="map-pin" :size="13" class="shrink-0" />
              {{ store.address || '地址待完善' }}
            </p>
            <p v-if="store.businessHours" class="mt-0.5 flex items-center gap-1 text-[12px] text-[var(--c-muted)]">
              <AppIcon name="clock" :size="13" class="shrink-0" />
              {{ store.businessHours }}
            </p>
          </div>
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
            <AppIcon name="chevron-right" :size="17" />
          </span>
        </button>
      </div>
    </section>

    <p class="mt-8 text-center text-[12px] text-[var(--c-muted)]">同桌多人可同时点单，购物车实时同步</p>
  </div>
</template>
