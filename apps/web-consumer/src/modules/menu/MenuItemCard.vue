<script setup lang="ts">
import { computed } from 'vue'
import { formatMoney, menuItemFromPrice } from '@restaurant/consumer-core'
import type { ConsumerMenuItem } from '@restaurant/shared'
import AppIcon from '@/shared/ui/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    item: ConsumerMenuItem
    adding?: boolean
    disabled?: boolean
    /** row：快捷点单横向卡；tile：聚餐模板大图卡 */
    variant?: 'row' | 'tile'
  }>(),
  { adding: false, disabled: false, variant: 'row' },
)

const emit = defineEmits<{ add: [] }>()

const describe = computed(() => {
  const parts: string[] = []
  if (props.item.skus.length > 1) parts.push(`${props.item.skus.length} 种规格`)
  if (props.item.optionGroups.length > 0) parts.push('可选口味')
  return parts.join(' · ')
})
</script>

<template>
  <!-- 聚餐模板：大图卡片，突出菜品视觉 -->
  <article v-if="variant === 'tile'" class="card overflow-hidden" :class="{ 'opacity-70': !item.orderable }">
    <div class="relative h-[112px] w-full overflow-hidden bg-[var(--c-primary-weak)]">
      <img v-if="item.imageUrl" :src="item.imageUrl" :alt="item.name" class="h-full w-full object-cover" loading="lazy" />
      <div
        v-else
        class="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--c-primary-weak)] to-[var(--c-surface-2)]"
      >
        <span class="flex h-12 w-12 items-center justify-center rounded-full bg-white/55 text-[22px] font-bold text-[var(--c-primary)]">
          {{ item.name.slice(0, 1) }}
        </span>
      </div>
      <div
        v-if="item.soldOut"
        class="absolute inset-0 flex items-center justify-center bg-black/45 text-[13px] font-semibold text-white"
      >
        已售罄
      </div>
    </div>
    <div class="flex items-end justify-between gap-2 p-3">
      <div class="min-w-0 flex-1">
        <h3 class="truncate text-[15px] font-semibold leading-snug">{{ item.name }}</h3>
        <p v-if="item.description" class="mt-1 line-clamp-1 text-[12px] text-[var(--c-muted)]">
          {{ item.description }}
        </p>
        <p class="mt-1.5 text-[15px] font-bold text-[var(--c-primary)]">
          {{ formatMoney(menuItemFromPrice(item)) }}
          <span v-if="item.skus.length > 1" class="text-[12px] font-normal text-[var(--c-muted)]">起</span>
        </p>
        <p v-if="describe" class="mt-0.5 truncate text-[12px] text-[var(--c-muted)]">{{ describe }}</p>
      </div>
      <button
        v-if="item.orderable"
        class="press hit-area flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md disabled:opacity-60"
        :disabled="adding || disabled"
        :aria-label="`添加${item.name}`"
        @click="emit('add')"
      >
        <span v-if="adding" class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
        <AppIcon v-else name="plus" :size="18" />
      </button>
      <span
        v-else
        class="shrink-0 rounded-full bg-[var(--c-surface-2)] px-2 py-1 text-[12px] font-medium text-[var(--c-muted)]"
      >
        {{ item.soldOut ? '已售罄' : item.orderableReason || '暂不可点' }}
      </span>
    </div>
  </article>

  <!-- 快捷点单：横向图文卡 -->
  <article v-else class="card flex gap-3 p-3" :class="{ 'opacity-70': !item.orderable }">
    <div class="relative h-[88px] w-[88px] shrink-0 overflow-hidden rounded-2xl bg-[var(--c-primary-weak)]">
      <img v-if="item.imageUrl" :src="item.imageUrl" :alt="item.name" class="h-full w-full object-cover" loading="lazy" />
      <div
        v-else
        class="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--c-primary-weak)] to-[var(--c-surface-2)] text-[30px] font-bold text-[var(--c-primary)]/70"
      >
        {{ item.name.slice(0, 1) }}
      </div>
      <div
        v-if="item.soldOut"
        class="absolute inset-0 flex items-center justify-center bg-black/45 text-[12px] font-semibold text-white"
      >
        已售罄
      </div>
    </div>

    <div class="flex min-w-0 flex-1 flex-col">
      <h3 class="truncate text-[15px] font-semibold leading-snug">{{ item.name }}</h3>
      <p
        v-if="item.description"
        class="mt-1 text-[12px] leading-relaxed text-[var(--c-muted)]"
        style="display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden"
      >
        {{ item.description }}
      </p>
      <div class="mt-auto flex items-end justify-between gap-2 pt-2">
        <div class="min-w-0">
          <p class="text-[16px] font-bold text-[var(--c-primary)]">
            {{ formatMoney(menuItemFromPrice(item)) }}
            <span v-if="item.skus.length > 1" class="text-[12px] font-normal text-[var(--c-muted)]">起</span>
          </p>
          <p v-if="describe" class="mt-0.5 truncate text-[12px] text-[var(--c-muted)]">
            {{ describe }}
          </p>
        </div>
        <button
          v-if="item.orderable"
          class="press hit-area flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md disabled:opacity-60"
          :disabled="adding || disabled"
          :aria-label="`添加${item.name}`"
          @click="emit('add')"
        >
          <span v-if="adding" class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          <AppIcon v-else name="plus" :size="18" />
        </button>
        <span
          v-else
          class="shrink-0 rounded-full bg-[var(--c-surface-2)] px-2.5 py-1 text-[12px] font-medium text-[var(--c-muted)]"
        >
          {{ item.soldOut ? '已售罄' : item.orderableReason || '暂不可点' }}
        </span>
      </div>
    </div>
  </article>
</template>
