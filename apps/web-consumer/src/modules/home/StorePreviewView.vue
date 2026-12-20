<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { CONSUMER_TEMPLATE_LABELS, CONSUMER_THEME_PRESET_LABELS } from '@restaurant/shared/constants'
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
      <button
        class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
        aria-label="返回"
        @click="router.back()"
      >
        <AppIcon name="arrow-left" :size="19" />
      </button>
      <h1 class="text-[16px] font-semibold">门店信息</h1>
    </header>

    <div v-if="storeQuery.isPending.value" class="space-y-4 p-4">
      <div class="skeleton h-48 rounded-[28px]" />
      <div class="skeleton h-28 rounded-3xl" />
    </div>

    <div v-else-if="storeQuery.isError.value || !store" class="flex flex-col items-center px-6 pt-24 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
        <AppIcon name="store" :size="30" />
      </div>
      <p class="mt-4 text-[17px] font-semibold">未找到该门店</p>
      <p class="mt-1 text-[13px] text-[var(--c-muted)]">门店可能已停业，请返回选择其他门店</p>
      <button
        class="press mt-6 rounded-full bg-[var(--c-primary)] px-6 py-2.5 text-[14px] font-semibold text-[var(--c-on-primary)]"
        @click="router.replace('/')"
      >
        选择其他门店
      </button>
    </div>

    <template v-else>
      <section class="px-4 pt-4">
        <div
          class="relative min-h-[188px] overflow-hidden rounded-[28px] p-6"
          style="background: linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))"
        >
          <img
            v-if="store.coverUrl"
            :src="store.coverUrl"
            :alt="store.name"
            class="absolute inset-0 h-full w-full object-cover"
          />
          <div
            v-if="store.coverUrl"
            class="absolute inset-0 bg-gradient-to-r from-[var(--c-bg)]/90 via-[var(--c-bg)]/60 to-[var(--c-bg)]/10"
          />
          <div class="absolute -right-10 -top-10 h-36 w-36 rounded-full bg-white/35" />
          <div class="relative flex items-center gap-4">
            <img
              v-if="store.logoUrl"
              :src="store.logoUrl"
              :alt="store.name"
              class="h-16 w-16 shrink-0 rounded-[22px] object-cover shadow-lg"
            />
            <div
              v-else
              class="flex h-16 w-16 shrink-0 items-center justify-center rounded-[22px] bg-[var(--c-primary)] text-[26px] font-bold text-[var(--c-on-primary)] shadow-lg"
            >
              {{ store.name.slice(0, 1) }}
            </div>
            <div class="min-w-0">
              <h2 class="text-[22px] font-bold leading-snug">{{ store.name }}</h2>
              <p v-if="store.heroTitle" class="mt-1 text-[13px] font-medium text-[var(--c-text)]/80">
                {{ store.heroTitle }}
              </p>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                <span class="inline-block rounded-full bg-white/60 px-2.5 py-0.5 text-[11px] font-medium">
                  {{ CONSUMER_THEME_PRESET_LABELS[store.themePreset] }}风格
                </span>
                <span class="inline-block rounded-full bg-white/60 px-2.5 py-0.5 text-[11px] font-medium">
                  {{ CONSUMER_TEMPLATE_LABELS[store.templateKey] }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-if="!store.orderingEnabled" class="mt-4 px-4">
        <div class="flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-3 text-[12.5px] leading-relaxed text-amber-800">
          <AppIcon name="warning" :size="16" class="mt-0.5 shrink-0" />
          <p>本店暂未开放扫码点单，请直接联系门店服务员点餐；如需了解营业信息可先致电门店。</p>
        </div>
      </section>

      <section v-if="store.announcement" class="mt-4 px-4">
        <div class="flex items-start gap-2 rounded-2xl bg-[var(--c-primary-weak)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--c-primary)]">
          <AppIcon name="sparkle" :size="16" class="mt-0.5 shrink-0" />
          <p>{{ store.announcement }}</p>
        </div>
      </section>

      <section class="mt-4 space-y-3 px-4">
        <div class="card space-y-3.5 p-4">
          <div class="flex items-start gap-3">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
              <AppIcon name="map-pin" :size="16" />
            </span>
            <div>
              <p class="text-[12px] text-[var(--c-muted)]">门店地址</p>
              <p class="mt-0.5 text-[14px] font-medium leading-relaxed">{{ store.address || '暂未填写地址' }}</p>
            </div>
          </div>
          <div class="h-px bg-[var(--c-border)]" />
          <div class="flex items-start gap-3">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
              <AppIcon name="clock" :size="16" />
            </span>
            <div>
              <p class="text-[12px] text-[var(--c-muted)]">营业时间</p>
              <p class="mt-0.5 text-[14px] font-medium">{{ store.businessHours || '以门店实际营业时间为准' }}</p>
            </div>
          </div>
          <template v-if="store.phone">
            <div class="h-px bg-[var(--c-border)]" />
            <a :href="`tel:${store.phone}`" class="flex items-center gap-3">
              <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
                <AppIcon name="phone" :size="16" />
              </span>
              <div class="flex-1">
                <p class="text-[12px] text-[var(--c-muted)]">联系电话</p>
                <p class="mt-0.5 text-[14px] font-medium text-[var(--c-primary)]">{{ store.phone }}</p>
              </div>
              <AppIcon name="chevron-right" :size="17" class="text-[var(--c-muted)]" />
            </a>
          </template>
        </div>

        <div v-if="store.orderingEnabled" class="card flex items-start gap-3 p-4">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
            <AppIcon name="scan" :size="16" />
          </span>
          <div>
            <p class="text-[14px] font-semibold">如何在该店点单</p>
            <p class="mt-1 text-[13px] leading-relaxed text-[var(--c-muted)]">
              到店后请扫描桌台上的二维码，系统会自动识别门店与桌号；同桌伙伴扫同一桌码可共享购物车。
            </p>
          </div>
        </div>
      </section>
    </template>

    <div
      v-if="store"
      class="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 glass-header px-4 pt-3 safe-bottom"
    >
      <button
        v-if="store.orderingEnabled"
        class="press flex w-full items-center justify-center gap-2 rounded-full bg-[var(--c-primary)] py-3.5 text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg"
        @click="router.push('/scan')"
      >
        <AppIcon name="scan" :size="18" />
        我已到店，扫桌台二维码
      </button>
      <button
        v-else
        class="press flex w-full items-center justify-center gap-2 rounded-full bg-[var(--c-surface)] py-3.5 text-[14px] font-semibold text-[var(--c-text)] shadow-sm"
        @click="router.replace('/')"
      >
        <AppIcon name="store" :size="18" />
        返回选择其他门店
      </button>
    </div>
  </div>
</template>
