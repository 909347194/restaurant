<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { consumerApi } from '@/shared/api'
import { applyTheme } from '@/shared/theme'
import AppIcon from '@/shared/ui/AppIcon.vue'

const router = useRouter()
const keyword = ref('')
const storesQuery = useQuery({
  queryKey: ['consumer-stores'],
  queryFn: () => consumerApi.listStores(),
  staleTime: 60_000,
})
const stores = computed(() => (storesQuery.data.value ?? []).filter((s) => s.inquiryEnabled))
const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return stores.value
  return stores.value.filter((s) => [s.name, s.address ?? ''].some((t) => t.toLowerCase().includes(q)))
})

onMounted(() => applyTheme('CLASSIC'))
</script>

<template>
  <div class="min-h-[100dvh] pb-10">
    <header class="glass-header sticky top-0 z-20 flex items-center gap-3 px-4 py-3 safe-top">
      <button class="press hit-area icon-btn h-9 w-9" aria-label="返回" @click="router.back()">
        <AppIcon name="arrow-left" :size="17" />
      </button>
      <div>
        <p class="eyebrow">Contact Store</p>
        <h1 class="type-serif mt-1 text-[17px] leading-none">联系门店</h1>
      </div>
    </header>

    <section class="px-4 pt-4">
      <div class="hero-panel px-5 py-5">
        <span class="hero-watermark" aria-hidden="true">问</span>
        <div class="relative">
          <p class="eyebrow">Reservation & Inquiry</p>
          <h2 class="type-serif mt-2 text-[23px] leading-snug">订座 · 包间 · 菜单咨询</h2>
          <p class="mt-2 max-w-[280px] text-[12.5px] leading-relaxed text-[var(--c-on-primary)]/76">
            选择要咨询的门店，在线留言即可；订座结果以门店回复为准。
          </p>
        </div>
      </div>

      <div class="mt-4 flex items-center gap-2.5 rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-2.5">
        <AppIcon name="search" :size="17" class="shrink-0 text-[var(--c-muted)]" />
        <input v-model="keyword" type="search" placeholder="搜索门店名称或地址" class="min-w-0 flex-1 bg-transparent py-0.5 text-[15px] outline-none" />
      </div>

      <div v-if="storesQuery.isPending.value" class="mt-4 space-y-3">
        <div v-for="i in 2" :key="i" class="card p-4"><div class="skeleton h-5 w-1/2 rounded" /><div class="skeleton mt-3 h-3 w-3/4 rounded" /></div>
      </div>
      <div v-else-if="storesQuery.isError.value" class="card mt-4 flex flex-col items-center px-5 py-8 text-center">
        <p class="type-serif text-[15px] font-semibold">门店列表加载失败</p>
        <button class="btn-primary mt-4 max-w-[160px]" @click="storesQuery.refetch()">重新加载</button>
      </div>
      <div v-else-if="filtered.length === 0" class="card mt-4 flex flex-col items-center px-5 py-10 text-center">
        <span class="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
          <AppIcon name="store" :size="25" />
        </span>
        <p class="type-serif mt-4 text-[15px] font-semibold">{{ keyword ? '没有匹配的门店' : '暂无可在线咨询的门店' }}</p>
        <p class="mt-1.5 max-w-[240px] text-[12px] leading-relaxed text-[var(--c-muted)]">
          {{ keyword ? '换个关键词试试' : '门店开启“联系门店”后会显示在这里；也可以直接致电门店咨询。' }}
        </p>
      </div>
      <div v-else class="mt-4 space-y-3">
        <button
          v-for="store in filtered"
          :key="store.id"
          class="card press flex w-full items-center gap-4 p-4 text-left"
          @click="router.push(`/store-chat/${store.id}`)"
        >
          <img v-if="store.logoUrl" :src="store.logoUrl" :alt="store.name" class="h-14 w-14 shrink-0 rounded-xl object-cover" />
          <span v-else class="type-serif flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[var(--c-primary-weak)] text-[20px] text-[var(--c-primary)]">
            {{ store.name.slice(0, 1) }}
          </span>
          <span class="min-w-0 flex-1">
            <span class="type-serif block truncate text-[16px] font-semibold tracking-[0.03em]">{{ store.name }}</span>
            <span class="mt-1 block truncate text-[12px] text-[var(--c-muted)]">{{ store.address || store.businessHours || '点击联系门店' }}</span>
            <span class="mt-2 inline-flex items-center gap-1 rounded-full bg-[var(--c-primary-weak)] px-2 py-0.5 text-[11px] text-[var(--c-primary)]">
              <AppIcon name="service" :size="12" /> 联系门店
            </span>
          </span>
          <AppIcon name="chevron-right" :size="17" class="shrink-0 text-[var(--c-muted)]" />
        </button>
      </div>
    </section>
  </div>
</template>
