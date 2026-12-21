<script setup lang="ts">
import { computed } from 'vue'
import { formatMoney, orderedDishQuantity, type ConsumerOrderedDish } from '@restaurant/consumer-core'
import type { ConsumerMenuItem } from '@restaurant/shared'
import AppIcon from '@/shared/ui/AppIcon.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'

const props = defineProps<{
  open: boolean
  dishes: ConsumerOrderedDish[]
  /** 当前菜单（用于判断已点菜品现在还能不能复点：下架 / 售罄 / 暂不可自助下单） */
  menuItems: ConsumerMenuItem[]
  canOrder: boolean
  blockReason: string
  cartCount: number
  cartAmount: number
  /** 正在加入购物车的已点行 key（防连点 + 按钮 loading） */
  replayingKey: string | null
}>()

const emit = defineEmits<{
  close: []
  replay: [dish: ConsumerOrderedDish]
  goCart: []
  goOrders: []
}>()

const totalQuantity = computed(() => orderedDishQuantity(props.dishes))
const itemById = computed(() => new Map(props.menuItems.map((item) => [item.storeGoodsId, item])))

/** 已点行能否一键复点：按下单时的商品 ID 匹配当前菜单（规格/选项是否还有效由父组件在提交前校验） */
function replayState(dish: ConsumerOrderedDish): { disabled: boolean; label: string } {
  if (!props.canOrder) return { disabled: true, label: '暂不可点' }
  const item = dish.storeGoodsId ? itemById.value.get(dish.storeGoodsId) : undefined
  if (!item) return { disabled: true, label: '已下架' }
  if (!item.orderable) return { disabled: true, label: item.soldOut ? '已售罄' : '暂不可点' }
  return { disabled: false, label: '再来一份' }
}

function specText(dish: ConsumerOrderedDish): string {
  const spec = [dish.skuName, ...dish.optionNames].filter(Boolean).join(' / ')
  return dish.remark ? `${spec ? `${spec} · ` : ''}备注：${dish.remark}` : spec
}
</script>

<template>
  <BottomSheet :open="open" title="本桌已点" aria-label="本桌已点菜品" @close="emit('close')">
    <div class="px-5 pb-5 pt-1">
      <p class="text-[12px] leading-relaxed tracking-[0.02em] text-[var(--c-muted)]">
        共 {{ totalQuantity }} 份 · 点「再来一份」加入购物车，提交后记为新一轮加菜。
      </p>

      <p v-if="!canOrder && blockReason" class="notice notice-warn mt-3">
        <AppIcon name="warning" :size="14" class="mt-0.5 shrink-0" />
        <span>{{ blockReason }}</span>
      </p>

      <ul v-if="dishes.length > 0" class="mt-3 space-y-2">
        <li
          v-for="dish in dishes"
          :key="dish.key"
          class="flex items-center gap-3 rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-3"
        >
          <div class="min-w-0 flex-1">
            <p class="type-serif truncate text-[15px] leading-snug text-[var(--c-text)]">{{ dish.name }}</p>
            <p v-if="specText(dish)" class="mt-1 truncate text-[12px] text-[var(--c-muted)]">
              {{ specText(dish) }}
            </p>
            <p class="mt-1 text-[11px] tracking-[0.03em] text-[var(--c-muted)]">
              已点 ×{{ dish.quantity }} · {{ formatMoney(dish.amount) }}
            </p>
          </div>
          <button
            class="press shrink-0 rounded-[10px] border px-3 py-1.5 text-[12px] font-semibold disabled:opacity-45"
            :class="
              replayState(dish).disabled
                ? 'border-[var(--c-border)] text-[var(--c-muted)]'
                : 'border-[var(--c-primary)]/55 text-[var(--c-primary)]'
            "
            :disabled="replayState(dish).disabled || replayingKey !== null"
            @click="emit('replay', dish)"
          >
            {{ replayingKey === dish.key ? '加入中…' : replayState(dish).label }}
          </button>
        </li>
      </ul>
      <p v-else class="mt-6 text-center text-[13px] text-[var(--c-muted)]">本桌还没有有效订单</p>

      <div class="mt-4 grid grid-cols-2 gap-2.5">
        <button class="btn-secondary" @click="emit('goOrders')">查看订单明细</button>
        <button v-if="cartCount > 0" class="btn-primary whitespace-nowrap" @click="emit('goCart')">
          去购物车 · {{ formatMoney(cartAmount) }}
        </button>
        <button v-else class="btn-primary" @click="emit('close')">继续看菜单</button>
      </div>
    </div>
  </BottomSheet>
</template>
