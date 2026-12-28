<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { consumerApi } from '@/shared/api'
import { applyTheme } from '@/shared/theme'
import AppIcon from '@/shared/ui/AppIcon.vue'

const route = useRoute()
const router = useRouter()
const storeId = computed(() => String(route.params.storeId ?? ''))

const storeQuery = useQuery({
  queryKey: computed(() => ['consumer-store', storeId.value]),
  queryFn: () => consumerApi.getStore(storeId.value),
  enabled: computed(() => !!storeId.value),
  retry: false,
})

const store = computed(() => storeQuery.data.value ?? null)

watch(
  store,
  (value) => {
    applyTheme(value ?? 'CLASSIC')
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  applyTheme('CLASSIC')
})
</script>

<template>
  <div class="min-h-[100dvh] pb-28">
    <header class="glass-header sticky top-0 z-20 flex items-center gap-3 px-4 py-3 safe-top">
      <button class="press hit-area icon-btn h-9 w-9" aria-label="返回" @click="router.back()">
        <AppIcon name="arrow-left" :size="17" />
      </button>
      <div>
        <p class="eyebrow">Restaurant</p>
        <h1 class="type-serif mt-1 text-[17px] leading-none">门店信息</h1>
      </div>
    </header>

    <div v-if="storeQuery.isPending.value" class="space-y-4 p-4">
      <div class="skeleton h-48 rounded-3xl" />
      <div class="skeleton h-28 rounded-2xl" />
    </div>

    <div v-else-if="storeQuery.isError.value || !store" class="flex flex-col items-center px-6 pt-24 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-muted)]">
        <AppIcon name="store" :size="28" />
      </div>
      <p class="type-serif mt-4 text-[18px] font-semibold">未找到该门店</p>
      <p class="mt-1.5 text-[12px] text-[var(--c-muted)]">门店可能已停业，请返回选择其他门店</p>
      <button class="btn-primary mt-6 max-w-[190px]" @click="router.replace('/')">选择其他门店</button>
    </div>

    <template v-else>
      <section class="px-4 pt-4">
        <div class="hero-panel min-h-[196px] p-6">
          <img
            v-if="store.coverUrl"
            :src="store.coverUrl"
            :alt="store.name"
            class="absolute inset-0 h-full w-full object-cover"
          />
          <div
            v-if="store.coverUrl"
            class="absolute inset-0 bg-gradient-to-r from-[#1b130e]/86 via-[#1b130e]/58 to-[#1b130e]/20"
          />
          <span class="hero-watermark" style="right: 6px; bottom: -28px; font-size: 126px" aria-hidden="true">店</span>
          <div class="relative flex items-center gap-4 pt-2">
            <img
              v-if="store.logoUrl"
              :src="store.logoUrl"
              :alt="store.name"
              class="h-16 w-16 shrink-0 rounded-xl border border-[var(--c-on-primary)]/25 object-cover"
            />
            <div
              v-else
              class="type-serif flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-[var(--c-accent)]/55 bg-[var(--c-on-primary)]/10 text-[26px] text-[var(--c-on-primary)]"
            >
              {{ store.name.slice(0, 1) }}
            </div>
            <div class="min-w-0">
              <p class="eyebrow">Table Dining</p>
              <h2 class="type-serif mt-2 text-[23px] leading-snug">{{ store.name }}</h2>
              <p v-if="store.heroTitle" class="mt-2 line-clamp-2 text-[12px] leading-relaxed tracking-[0.04em] text-[var(--c-on-primary)]/76">
                {{ store.heroTitle }}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section v-if="!store.orderingEnabled" class="mt-4 px-4">
        <div class="notice notice-warn">
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <p>
            本店暂未开放扫码点单，请直接联系门店服务员点餐；
            {{ store.inquiryEnabled ? '订座、包间或菜单问题可点击下方「联系门店」在线咨询。' : '如需了解营业信息可先致电门店。' }}
          </p>
        </div>
      </section>

      <section v-if="store.announcement" class="mt-4 px-4">
        <div class="flex items-start gap-2.5 border-y border-[var(--c-border)] py-3 text-[13px] leading-relaxed text-[var(--c-text)]">
          <AppIcon name="sparkle" :size="15" class="mt-0.5 shrink-0 text-[var(--c-accent)]" />
          <p>{{ store.announcement }}</p>
        </div>
      </section>

      <section class="mt-5 space-y-3 px-4">
        <div class="card px-4">
          <div class="flex items-start gap-3 border-b border-[var(--c-border)] py-4">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="map-pin" :size="15" />
            </span>
            <div>
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">门店地址</p>
              <p class="mt-1 text-[14px] font-medium leading-relaxed">{{ store.address || '暂未填写地址' }}</p>
            </div>
          </div>
          <div class="flex items-start gap-3 border-b border-[var(--c-border)] py-4">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="clock" :size="15" />
            </span>
            <div>
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">营业时间</p>
              <p class="mt-1 text-[14px] font-medium tracking-[0.02em]">{{ store.businessHours || '以门店实际营业时间为准' }}</p>
            </div>
          </div>
          <a v-if="store.phone" :href="`tel:${store.phone}`" class="flex items-center gap-3 py-4">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="phone" :size="15" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">打电话联系门店</p>
              <p class="type-serif mt-1 text-[15px] font-semibold tracking-[0.02em] text-[var(--c-primary)]">{{ store.phone }}</p>
            </div>
            <span class="btn-outline-primary inline-flex h-7 shrink-0 items-center gap-1 px-2.5 text-[12px]">
              <AppIcon name="phone" :size="12" />
              拨打
            </span>
          </a>
        </div>

        <div v-if="store.orderingEnabled" class="card p-4">
          <div class="flex items-start gap-3">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="scan" :size="15" />
            </span>
            <div>
              <p class="type-serif text-[15px] font-semibold">如何在该店点单</p>
              <p class="mt-1.5 text-[12px] leading-[1.8] text-[var(--c-muted)]">
                到店后请扫描桌台上的二维码，系统会自动识别门店与桌号；同桌伙伴扫同一桌码可共享购物车。
              </p>
            </div>
          </div>
        </div>
      </section>
    </template>

    <div
      v-if="store"
      class="bottom-bar fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 px-4 pt-3 safe-bottom"
    >
      <div v-if="store.orderingEnabled || store.inquiryEnabled" class="flex items-center gap-2.5">
        <button
          v-if="store.inquiryEnabled"
          class="press btn-secondary h-[50px] !w-auto shrink-0 px-4"
          @click="router.push(`/store-chat/${store.id}`)"
        >
          <AppIcon name="service" :size="17" />
          联系门店
        </button>
        <button v-if="store.orderingEnabled" class="press btn-primary min-w-0 flex-1" @click="router.push('/scan')">
          <AppIcon name="scan" :size="17" />
          扫码点单
        </button>
      </div>
      <button v-else class="press btn-secondary h-[50px]" @click="router.replace('/')">
        <AppIcon name="store" :size="17" />
        返回选择其他门店
      </button>
    </div>
  </div>
</template>
