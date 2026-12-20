<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  CONSUMER_CART_MAX_QUANTITY,
  CONSUMER_CART_REMARK_MAX_LENGTH,
  type ConsumerMenuItem,
} from '@restaurant/shared'
import { formatMoney, lineAmount, previewUnitPrice } from '@restaurant/consumer-core'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import Stepper from '@/shared/ui/QuantityStepper.vue'

const props = defineProps<{ open: boolean; item: ConsumerMenuItem | null; submitting: boolean }>()
const emit = defineEmits<{
  close: []
  add: [payload: { skuId?: string; optionIds: string[]; quantity: number; remark: string }]
}>()

const skuId = ref<string | null>(null)
const selectedOptions = ref<string[]>([])
const quantity = ref(1)
const remark = ref('')

watch(
  () => [props.open, props.item?.storeGoodsId] as const,
  ([open]) => {
    if (!open || !props.item) return
    quantity.value = 1
    remark.value = ''
    skuId.value = props.item.skus[0]?.id ?? null
    const defaults: string[] = []
    for (const group of props.item.optionGroups) {
      if (group.selectMode === 'SINGLE' && group.required && group.options[0]) {
        defaults.push(group.options[0].id)
      }
    }
    selectedOptions.value = defaults
  },
  { immediate: true },
)

const unitPrice = computed(() =>
  props.item ? previewUnitPrice(props.item, skuId.value, selectedOptions.value) : 0,
)
const subtotal = computed(() => lineAmount(unitPrice.value, quantity.value))

function toggleOption(groupId: string, optionId: string, selectMode: 'SINGLE' | 'MULTIPLE'): void {
  const item = props.item
  if (!item) return
  const group = item.optionGroups.find((g) => g.id === groupId)
  if (!group) return
  if (selectMode === 'SINGLE') {
    selectedOptions.value = [...selectedOptions.value.filter((id) => !group.options.some((o) => o.id === id)), optionId]
    return
  }
  if (selectedOptions.value.includes(optionId)) {
    selectedOptions.value = selectedOptions.value.filter((id) => id !== optionId)
  } else {
    selectedOptions.value = [...selectedOptions.value, optionId]
  }
}

const missingRequiredGroup = computed(() => {
  const item = props.item
  if (!item) return false
  return item.optionGroups.some(
    (g) => g.required && !g.options.some((o) => selectedOptions.value.includes(o.id)),
  )
})

function submit(): void {
  if (!props.item || props.submitting || missingRequiredGroup.value) return
  emit('add', {
    skuId: skuId.value ?? undefined,
    optionIds: [...selectedOptions.value],
    quantity: quantity.value,
    remark: remark.value.trim(),
  })
}
</script>

<template>
  <BottomSheet :open="open && !!item" @close="emit('close')">
    <div v-if="item" class="px-5 pb-5 pt-4">
      <div class="flex items-start gap-3.5">
        <div class="h-20 w-20 shrink-0 overflow-hidden rounded-2xl bg-[var(--c-primary-weak)]">
          <img v-if="item.imageUrl" :src="item.imageUrl" :alt="item.name" class="h-full w-full object-cover" />
          <div v-else class="flex h-full w-full items-center justify-center text-[28px] font-bold text-[var(--c-primary)]">
            {{ item.name.slice(0, 1) }}
          </div>
        </div>
        <div class="min-w-0 flex-1 pt-1">
          <h2 class="text-[19px] font-bold leading-snug">{{ item.name }}</h2>
          <p v-if="item.description" class="mt-1 text-[12px] leading-relaxed text-[var(--c-muted)]">
            {{ item.description }}
          </p>
          <p class="mt-2 text-[16px] font-bold text-[var(--c-primary)]">
            {{ formatMoney(unitPrice) }}
            <span class="ml-1 text-[11px] font-normal text-[var(--c-muted)]">/ {{ item.unit }}</span>
          </p>
        </div>
      </div>

      <div class="mt-5 space-y-5">
        <!-- 规格 -->
        <div v-if="item.skus.length > 0">
          <div class="mb-2.5 flex items-center gap-1.5">
            <h3 class="text-[14px] font-semibold">规格</h3>
            <span class="rounded bg-[var(--c-primary-weak)] px-1.5 py-0.5 text-[10px] text-[var(--c-primary)]">必选</span>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="sku in item.skus"
              :key="sku.id"
              class="press rounded-xl px-4 py-2 text-[13px] font-medium"
              :class="
                skuId === sku.id
                  ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                  : 'bg-[var(--c-surface-2)]'
              "
              @click="skuId = sku.id"
            >
              {{ sku.name }}
              <span v-if="sku.priceAdjust !== 0" class="ml-0.5 text-[11px] opacity-80">
                {{ sku.priceAdjust > 0 ? '+' : '' }}{{ sku.priceAdjust }}
              </span>
            </button>
          </div>
        </div>

        <!-- 选项组 -->
        <div v-for="group in item.optionGroups" :key="group.id">
          <div class="mb-2.5 flex items-center gap-1.5">
            <h3 class="text-[14px] font-semibold">{{ group.name }}</h3>
            <span
              class="rounded px-1.5 py-0.5 text-[10px]"
              :class="
                group.required
                  ? 'bg-[var(--c-primary-weak)] text-[var(--c-primary)]'
                  : 'bg-[var(--c-surface-2)] text-[var(--c-muted)]'
              "
            >
              {{ group.required ? '必选' : '选填' }} · {{ group.selectMode === 'SINGLE' ? '单选' : '多选' }}
            </span>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="opt in group.options"
              :key="opt.id"
              class="press rounded-xl px-4 py-2 text-[13px] font-medium"
              :class="
                selectedOptions.includes(opt.id)
                  ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                  : 'bg-[var(--c-surface-2)]'
              "
              @click="toggleOption(group.id, opt.id, group.selectMode)"
            >
              {{ opt.name }}
              <span v-if="opt.priceAdjust !== 0" class="ml-0.5 text-[11px] opacity-80">
                {{ opt.priceAdjust > 0 ? '+' : '' }}{{ opt.priceAdjust }}
              </span>
            </button>
          </div>
        </div>

        <!-- 口味备注 -->
        <div>
          <div class="mb-2 flex items-center justify-between">
            <h3 class="text-[14px] font-semibold">口味备注</h3>
            <span class="text-[11px] text-[var(--c-muted)]">
              {{ remark.length }}/{{ CONSUMER_CART_REMARK_MAX_LENGTH }}
            </span>
          </div>
          <input
            v-model="remark"
            type="text"
            :maxlength="CONSUMER_CART_REMARK_MAX_LENGTH"
            placeholder="如：少辣、不要香菜（选填）"
            class="w-full rounded-xl bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[14px] outline-none placeholder:text-[var(--c-muted)]/70"
          />
        </div>

        <div class="flex items-center justify-between pt-1">
          <div>
            <p class="text-[12px] text-[var(--c-muted)]">数量</p>
            <p class="mt-0.5 text-[18px] font-bold text-[var(--c-primary)]">{{ formatMoney(subtotal) }}</p>
          </div>
          <Stepper v-model="quantity" :min="1" :max="CONSUMER_CART_MAX_QUANTITY" />
        </div>
      </div>

      <button
        class="press mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--c-primary)] py-3.5 text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg disabled:opacity-50"
        :disabled="submitting || missingRequiredGroup"
        @click="submit"
      >
        <span v-if="submitting" class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
        {{ missingRequiredGroup ? '请选择必选项' : submitting ? '加入中…' : `加入购物车 · ${formatMoney(subtotal)}` }}
      </button>
      <p v-if="item.status === 'SOLD_OUT'" class="mt-2 text-center text-[12px] text-amber-700">
        该菜品刚刚售罄，请刷新菜单后选择其他菜品
      </p>
    </div>
  </BottomSheet>
</template>
