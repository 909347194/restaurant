<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CONSUMER_CART_MAX_QUANTITY, CONSUMER_CART_REMARK_MAX_LENGTH } from '@restaurant/shared/constants'
import type { ConsumerMenuItem } from '@restaurant/shared'
import {
  defaultOptionIds,
  formatMoney,
  formatPricePerUnit,
  lineAmount,
  missingRequiredOptionGroup,
  previewUnitPrice,
  reconcileOptionSelection,
  toggleOptionId,
} from '@restaurant/consumer-core'
import BottomSheet from '@/shared/ui/BottomSheet.vue'
import Stepper from '@/shared/ui/QuantityStepper.vue'

const props = defineProps<{
  open: boolean
  item: ConsumerMenuItem | null
  submitting: boolean
}>()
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
    selectedOptions.value = defaultOptionIds(props.item)
  },
  { immediate: true },
)

// 同一菜品被菜单刷新（规格/选项下架、新增必选组）：校准失效选择，保留用户仍有效的选择
watch(
  () => props.item,
  (item) => {
    if (!item || !props.open) return
    const next = reconcileOptionSelection(item, skuId.value, selectedOptions.value)
    if (next.skuId !== skuId.value) skuId.value = next.skuId
    if (
      next.optionIds.length !== selectedOptions.value.length ||
      next.optionIds.some((id, index) => id !== selectedOptions.value[index])
    ) {
      selectedOptions.value = next.optionIds
    }
  },
)

const unitPrice = computed(() =>
  props.item ? previewUnitPrice(props.item, skuId.value, selectedOptions.value) : 0,
)
const weighted = computed(() => props.item?.pricingType === 'WEIGHTED')
const subtotal = computed(() => lineAmount(unitPrice.value, quantity.value))

function toggleOption(groupId: string, optionId: string): void {
  const item = props.item
  if (!item) return
  selectedOptions.value = toggleOptionId(item, selectedOptions.value, groupId, optionId)
}

const missingRequiredGroup = computed(() => {
  const item = props.item
  if (!item) return false
  return missingRequiredOptionGroup(item, selectedOptions.value) !== null
})

const unavailable = computed(() => !!props.item && !props.item.orderable)

function submit(): void {
  if (!props.item || props.submitting || missingRequiredGroup.value || !props.item.orderable) return
  emit('add', {
    skuId: skuId.value ?? undefined,
    optionIds: [...selectedOptions.value],
    quantity: weighted.value ? 1 : quantity.value,
    remark: remark.value.trim(),
  })
}
</script>

<template>
  <BottomSheet :open="open && !!item" aria-label="选择规格与口味" @close="emit('close')">
    <div v-if="item" class="px-5 pb-5 pt-4">
      <div class="flex items-start gap-4">
        <div class="h-[84px] w-[84px] shrink-0 overflow-hidden rounded-xl border border-[var(--c-border)]">
          <img v-if="item.imageUrl" :src="item.imageUrl" :alt="item.name" class="h-full w-full object-cover" />
          <div v-else class="dish-placeholder h-full w-full">
            <span class="dish-seal text-[26px]">{{ item.name.slice(0, 1) }}</span>
          </div>
        </div>
        <div class="min-w-0 flex-1 pt-0.5">
          <h2 class="type-serif text-[20px] leading-snug">{{ item.name }}</h2>
          <p v-if="item.description" class="mt-1.5 text-[12px] leading-[1.7] text-[var(--c-muted)]">
            {{ item.description }}
          </p>
          <p v-if="item.portionNote" class="mt-1 text-[11px] leading-[1.6] text-[var(--c-accent)]">
            出品口径：{{ item.portionNote }}
          </p>
          <p class="mt-2 font-sans text-[13px] font-medium text-[var(--c-muted)]">
            {{ formatPricePerUnit(unitPrice, item.unit) }}
          </p>
          <p v-if="weighted" class="mt-1 text-[11px] leading-relaxed text-[var(--c-accent)]">
            称重菜下单后由服务员称重并录入金额，购物车先不显示金额
          </p>
        </div>
      </div>

      <hr class="hairline my-4" />

      <div class="space-y-5">
        <!-- 规格 -->
        <div v-if="item.skus.length > 0">
          <div class="mb-2.5 flex items-center gap-2">
            <h3 class="text-[13px] font-semibold tracking-[0.06em]">规格</h3>
            <span class="rounded border border-[var(--c-accent)]/45 px-1.5 py-0.5 text-[10px] tracking-[0.08em] text-[var(--c-accent)]">必选</span>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="sku in item.skus"
              :key="sku.id"
              :aria-pressed="skuId === sku.id"
              class="press rounded-[10px] border px-4 py-2.5 text-[13px] font-medium"
              :class="
                skuId === sku.id
                  ? 'border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                  : 'border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]'
              "
              @click="skuId = sku.id"
            >
              {{ sku.name }}
              <span v-if="sku.priceAdjust !== 0" class="ml-0.5 text-[11px] opacity-75">
                {{ sku.priceAdjust > 0 ? '+' : '' }}{{ sku.priceAdjust }}
              </span>
            </button>
          </div>
        </div>

        <!-- 选项组 -->
        <div v-for="group in item.optionGroups" :key="group.id">
          <div class="mb-2.5 flex items-center gap-2">
            <h3 class="text-[13px] font-semibold tracking-[0.06em]">{{ group.name }}</h3>
            <span
              class="rounded border px-1.5 py-0.5 text-[10px] tracking-[0.06em]"
              :class="
                group.required
                  ? 'border-[var(--c-accent)]/45 text-[var(--c-accent)]'
                  : 'border-[var(--c-border)] text-[var(--c-muted)]'
              "
            >
              {{ group.required ? '必选' : '选填' }} · {{ group.selectMode === 'SINGLE' ? '单选' : '多选' }}
            </span>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="opt in group.options"
              :key="opt.id"
              :aria-pressed="selectedOptions.includes(opt.id)"
              class="press rounded-[10px] border px-4 py-2.5 text-[13px] font-medium"
              :class="
                selectedOptions.includes(opt.id)
                  ? 'border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]'
                  : 'border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]'
              "
              @click="toggleOption(group.id, opt.id)"
            >
              {{ opt.name }}
              <span v-if="opt.priceAdjust !== 0" class="ml-0.5 text-[11px] opacity-75">
                {{ opt.priceAdjust > 0 ? '+' : '' }}{{ opt.priceAdjust }}
              </span>
            </button>
          </div>
        </div>

        <!-- 口味备注 -->
        <div>
          <div class="mb-2 flex items-center justify-between">
            <h3 class="text-[13px] font-semibold tracking-[0.06em]">口味备注</h3>
            <span class="text-[11px] text-[var(--c-muted)]">
              {{ remark.length }}/{{ CONSUMER_CART_REMARK_MAX_LENGTH }}
            </span>
          </div>
          <input
            v-model="remark"
            type="text"
            :maxlength="CONSUMER_CART_REMARK_MAX_LENGTH"
            placeholder="如：少辣、不要香菜（选填）"
            class="field"
          />
        </div>

        <div class="flex items-center justify-between border-t border-[var(--c-border)] pt-4">
          <div>
            <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">
              {{ weighted ? '称重计价' : '数量' }}
            </p>
            <p v-if="weighted" class="mt-0.5 text-[12px] text-[var(--c-muted)]">金额待服务员称重后录入</p>
            <p v-else class="mt-0.5 font-sans text-[14px] font-medium text-[var(--c-muted)]">
              {{ formatMoney(subtotal) }}
            </p>
          </div>
          <Stepper v-if="!weighted" v-model="quantity" :min="1" :max="CONSUMER_CART_MAX_QUANTITY" />
          <span
            v-else
            class="rounded-full border border-[var(--c-border)] px-3 py-1.5 text-[12px] text-[var(--c-muted)]"
          >
            1 份 · 待称重
          </span>
        </div>
      </div>

      <button
        class="press btn-primary mt-6"
        :disabled="submitting || missingRequiredGroup || unavailable"
        @click="submit"
      >
        <span v-if="submitting" class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
        {{
          unavailable
            ? item.orderableReason || '该菜品暂不可点'
            : missingRequiredGroup
              ? '请选择必选项'
              : submitting
                ? '加入中…'
                : weighted
                  ? '加入购物车（待称重）'
                  : '加入购物车'
        }}
      </button>
      <p v-if="unavailable" class="mt-2 text-center text-[12px] text-[#7c2b20]">
        {{ item.soldOut ? '该菜品刚刚售罄，请刷新菜单后选择其他菜品' : '该菜品暂不可自助下单，请联系服务员' }}
      </p>
    </div>
  </BottomSheet>
</template>
