<script setup lang="ts">
import { computed } from 'vue'
import { formatPricePerUnit, menuItemFromPrice } from '@restaurant/consumer-core'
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
  if (props.item.pricingType === 'WEIGHTED') parts.push('称重计价')
  if (props.item.skus.length > 1) parts.push(`${props.item.skus.length} 种规格`)
  if (props.item.optionGroups.length > 0) {
    parts.push(props.item.optionGroups.some((g) => g.required) ? '需选口味' : '可选口味')
  }
  if (props.item.portionNote) parts.push(props.item.portionNote)
  return parts.join(' · ')
})
</script>

<template>
  <!-- 聚餐模板：大图卡片，突出菜品视觉 -->
  <article v-if="variant === 'tile'" class="card overflow-hidden" :class="{ 'opacity-70': !item.orderable }">
    <div class="relative h-[148px] w-full overflow-hidden">
      <img v-if="item.imageUrl" :src="item.imageUrl" :alt="item.name" class="h-full w-full object-cover" loading="lazy" />
      <div v-else class="dish-placeholder h-full w-full">
        <span class="dish-seal text-[34px]">{{ item.name.slice(0, 1) }}</span>
      </div>
      <div v-if="item.soldOut" class="sold-out-veil">
        <span class="type-serif text-[13px] tracking-[0.14em]">已售罄</span>
        <small>SOLD OUT</small>
      </div>
    </div>
    <div class="p-3.5 pb-3.5 pt-3">
      <h3 class="type-serif line-clamp-1 text-[16px] leading-snug">{{ item.name }}</h3>
      <p v-if="item.description" class="mt-1.5 line-clamp-2 text-[12px] leading-[1.7] text-[var(--c-muted)]">
        {{ item.description }}
      </p>
      <div class="mt-3 flex items-end justify-between gap-2 border-t border-[var(--c-border)] pt-2.5">
        <div class="min-w-0">
          <p class="font-sans text-[13px] font-medium leading-none text-[var(--c-muted)]">
            {{ formatPricePerUnit(menuItemFromPrice(item), item.unit) }}
            <span v-if="item.skus.length > 1" class="ml-0.5 text-[10px] font-normal text-[var(--c-muted)]/85">起</span>
          </p>
          <p v-if="describe" class="mt-1.5 truncate text-[11px] tracking-[0.03em] text-[var(--c-muted)]">{{ describe }}</p>
        </div>
        <button
          v-if="item.orderable"
          class="press hit-area flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] disabled:opacity-60"
          :disabled="adding || disabled"
          :aria-label="`添加${item.name}`"
          @click="emit('add')"
        >
          <span v-if="adding" class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          <AppIcon v-else name="plus" :size="16" />
        </button>
        <span
          v-else
          class="shrink-0 rounded-md border border-[var(--c-border)] px-2 py-1 text-[11px] font-medium text-[var(--c-muted)]"
        >
          {{ item.soldOut ? '已售罄' : item.orderableReason || '暂不可点' }}
        </span>
      </div>
    </div>
  </article>

  <!-- 快捷点单：横向图文卡 -->
  <article v-else class="card flex gap-3.5 p-3.5" :class="{ 'opacity-70': !item.orderable }">
    <div class="relative h-[92px] w-[92px] shrink-0 overflow-hidden rounded-xl">
      <img v-if="item.imageUrl" :src="item.imageUrl" :alt="item.name" class="h-full w-full object-cover" loading="lazy" />
      <div v-else class="dish-placeholder h-full w-full">
        <span class="dish-seal text-[28px]">{{ item.name.slice(0, 1) }}</span>
      </div>
      <div v-if="item.soldOut" class="sold-out-veil">
        <span class="type-serif text-[12px] tracking-[0.1em]">已售罄</span>
      </div>
    </div>

    <div class="flex min-w-0 flex-1 flex-col">
      <h3 class="type-serif line-clamp-1 text-[16px] leading-snug">{{ item.name }}</h3>
      <p
        v-if="item.description"
        class="mt-1.5 text-[12px] leading-[1.7] text-[var(--c-muted)]"
        style="display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden"
      >
        {{ item.description }}
      </p>
      <div class="mt-auto flex items-end justify-between gap-2 pt-2.5">
        <div class="min-w-0">
          <p class="font-sans text-[13px] font-medium leading-none text-[var(--c-muted)]">
            {{ formatPricePerUnit(menuItemFromPrice(item), item.unit) }}
            <span v-if="item.skus.length > 1" class="ml-0.5 text-[10px] font-normal text-[var(--c-muted)]/85">起</span>
          </p>
          <p v-if="describe" class="mt-1.5 truncate text-[11px] tracking-[0.03em] text-[var(--c-muted)]">
            {{ describe }}
          </p>
        </div>
        <button
          v-if="item.orderable"
          class="press hit-area flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)] disabled:opacity-60"
          :disabled="adding || disabled"
          :aria-label="`添加${item.name}`"
          @click="emit('add')"
        >
          <span v-if="adding" class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          <AppIcon v-else name="plus" :size="16" />
        </button>
        <span
          v-else
          class="shrink-0 rounded-md border border-[var(--c-border)] px-2 py-1 text-[11px] font-medium text-[var(--c-muted)]"
        >
          {{ item.soldOut ? '已售罄' : item.orderableReason || '暂不可点' }}
        </span>
      </div>
    </div>
  </article>
</template>