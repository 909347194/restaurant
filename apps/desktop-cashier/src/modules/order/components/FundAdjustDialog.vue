<script setup lang="ts">
/**
 * 整单退款 / 经理免单的资金调整弹窗（点单页与收款页共用，避免两端表单分叉）。
 *
 * 资金操作必须双人复核：复核经理输入本人 11 位工号 + 4-6 位资金 PIN（与登录密码不同），
 * 后端校验复核人资格与「非本人」原则并留痕。免单模式金额锁死为当前剩余净额不可改。
 * 表单只负责收集与基础展示，金额/原因/工号/PIN 的最终校验与提交由 useOrderItemOps.confirmFund 统一处理。
 */
import { computed, ref, watch } from "vue";
import { orderNetAmount, type Order } from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
  /** true = 免单（DISCOUNT 覆盖剩余净额）；false = 整单退款（可改小金额部分退） */
  compMode: boolean;
  order: Order | null;
  submitting: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [payload: { amount: number; reason: string; employeeNo: string; pin: string }];
}>();

const employeeNo = ref("");
const pin = ref("");
const amountInput = ref<number | string>(0);
const reason = ref("");

const remaining = computed(() => (props.order ? orderNetAmount(props.order) : 0));

/** 每次打开重置表单：默认带出当前剩余可退/可免净额；免单预填原因 */
watch(
  [() => props.open, () => props.order?.id, () => props.compMode],
  ([open]) => {
    if (!open) return;
    employeeNo.value = "";
    pin.value = "";
    amountInput.value = remaining.value;
    reason.value = props.compMode ? "经理确认免单" : "";
  },
  { immediate: true },
);

/** 免单金额恒等于当前剩余净额，不随输入框变化 */
const amount = computed(() => {
  if (props.compMode) return remaining.value;
  const value = Number(amountInput.value);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
});

/** 防连点：提交中直接吞掉重复回车/点击 */
function submit(): void {
  if (props.submitting) return;
  emit("confirm", {
    amount: amount.value,
    reason: reason.value.trim(),
    employeeNo: employeeNo.value.trim(),
    pin: pin.value.trim(),
  });
}

const title = computed(() => (props.compMode ? "经理免单" : "整单退款"));
const description = computed(() => {
  const order = props.order;
  const head = `订单 ${order?.orderNo ?? ""} 实收 ${formatMoney(order?.totalAmount ?? 0)}，当前 ${
    props.compMode ? "可免" : "最多可退"
  } ${formatMoney(remaining.value)}。`;
  const tail = props.compMode
    ? "免单将计入售后与报表净额，操作人与复核人双双留痕，提交后不可撤销。"
    : "退款将计入售后与报表净额，操作人与复核人双双留痕，提交后不可撤销。";
  return `${head}${tail}`;
});
const confirmText = computed(
  () => `${props.compMode ? "确认免单" : "确认退款"} ${formatMoney(amount.value)}`,
);
const reasonLabel = computed(() => (props.compMode ? "免单原因" : "退款原因"));
</script>

<template>
  <ConfirmDialog
    :open="props.open"
    :title="title"
    :description="description"
    :confirm-text="confirmText"
    danger
    :loading="props.submitting"
    @update:open="(value) => emit('update:open', value)"
    @confirm="submit"
  >
    <div class="mt-4 space-y-3">
      <div class="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
        资金操作需双人确认：请复核经理输入本人 11 位工号与 4-6 位资金
        PIN（与登录密码不同），系统记录操作人与复核人。
      </div>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">复核人工号</span>
        <input
          v-model="employeeNo"
          type="text"
          inputmode="numeric"
          maxlength="11"
          placeholder="经理 11 位工号"
          class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
          :disabled="props.submitting"
          @keydown.enter.prevent="submit"
        />
      </label>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">复核人资金 PIN</span>
        <input
          v-model="pin"
          type="password"
          inputmode="numeric"
          maxlength="6"
          placeholder="4-6 位数字"
          class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
          :disabled="props.submitting"
          @keydown.enter.prevent="submit"
        />
      </label>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">{{
          props.compMode ? "免单金额（元，剩余全额）" : "退款金额（元）"
        }}</span>
        <input
          v-model.number="amountInput"
          type="number"
          min="0.01"
          step="0.01"
          class="h-10 w-full rounded-md border px-3 text-base tabular-nums outline-none focus-visible:border-ring disabled:bg-muted"
          :disabled="props.submitting || props.compMode"
          @keydown.enter.prevent="submit"
        />
      </label>
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">{{ reasonLabel }}</span>
        <input
          v-model="reason"
          type="text"
          maxlength="200"
          :placeholder="
            props.compMode
              ? '如：菜品问题经理确认免单（2-200 字）'
              : '如：菜品问题协商整单退 / 顾客投诉（2-200 字）'
          "
          class="h-10 w-full rounded-md border px-3 text-sm outline-none focus-visible:border-ring"
          :disabled="props.submitting"
          @keydown.enter.prevent="submit"
        />
      </label>
    </div>
  </ConfirmDialog>
</template>
