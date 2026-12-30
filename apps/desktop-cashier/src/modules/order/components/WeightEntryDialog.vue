<script setup lang="ts">
/**
 * 称重菜录入金额弹窗：
 * - 金额必填（>0），由员工按实际称重填写；
 * - 重量选填（>0），不填由服务端按 金额 ÷ 单价 折算；
 * - 仅未收款且未上菜的称重行可录入，录入后订单应收同步更新。
 */
import { computed, ref, watch } from "vue";
import type { OrderItem } from "@restaurant/shared";
import { formatMoney, roundMoney } from "@/shared/utils/money";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
  item: OrderItem | null;
  submitting: boolean;
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [payload: { amount: number; weight?: number }];
}>();

const amount = ref<string>("");
const weight = ref<string>("");
const errorMessage = ref("");

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    amount.value = "";
    weight.value = "";
    errorMessage.value = "";
  },
);

const unitPrice = computed(() => Number(props.item?.unitPrice ?? 0));
const unit = computed(() => props.item?.unit ?? "斤");
const parsedAmount = computed(() => Math.round(Number(amount.value) * 100) / 100);
const parsedWeight = computed(() => {
  if (!weight.value.trim()) return null;
  const value = Number(weight.value);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) / 1000 : null;
});
const derivedWeight = computed(() => {
  if (!Number.isFinite(parsedAmount.value) || parsedAmount.value <= 0) return null;
  if (parsedWeight.value !== null) return parsedWeight.value;
  if (unitPrice.value <= 0) return null;
  return Math.round((parsedAmount.value / unitPrice.value + Number.EPSILON) * 1000) / 1000;
});

function confirm() {
  errorMessage.value = "";
  if (!Number.isFinite(parsedAmount.value) || parsedAmount.value <= 0) {
    errorMessage.value = "请输入大于 0 的称重金额";
    return;
  }
  if (weight.value.trim() && parsedWeight.value === null) {
    errorMessage.value = "重量需为大于 0 的数字，或留空由系统折算";
    return;
  }
  emit("confirm", {
    amount: roundMoney(parsedAmount.value),
    ...(parsedWeight.value !== null ? { weight: parsedWeight.value } : {}),
  });
}
</script>

<template>
  <ConfirmDialog
    :open="props.open"
    title="录入称重金额"
    :description="
      props.item
        ? `${props.item.goodsName} · 单价 ${formatMoney(unitPrice)}/${unit}，请按实际称重填写金额`
        : ''
    "
    confirm-text="确认录入"
    :loading="props.submitting"
    @update:open="(value) => emit('update:open', value)"
    @confirm="confirm"
  >
    <div class="mt-4 space-y-3">
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">称重金额（元）<span class="ml-0.5 text-destructive">*</span></span>
        <input
          v-model="amount"
          type="number"
          min="0"
          step="0.01"
          inputmode="decimal"
          placeholder="如：58.00"
          class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
          :disabled="props.submitting"
          @keydown.enter.prevent="confirm"
        />
      </label>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">实际重量（{{ unit }}，选填）</span>
        <input
          v-model="weight"
          type="number"
          min="0"
          step="0.001"
          inputmode="decimal"
          :placeholder="`不填则按 金额 ÷ 单价 折算`"
          class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
          :disabled="props.submitting"
          @keydown.enter.prevent="confirm"
        />
      </label>
      <div v-if="derivedWeight !== null" class="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
        折算重量约 <span class="font-medium text-foreground tabular-nums">{{ derivedWeight }} {{ unit }}</span>
        ，录入后本单应收增加
        <span class="font-medium text-foreground tabular-nums">{{ formatMoney(parsedAmount) }}</span>
      </div>
      <p v-if="errorMessage" class="text-xs text-destructive" role="alert">{{ errorMessage }}</p>
    </div>
  </ConfirmDialog>
</template>
