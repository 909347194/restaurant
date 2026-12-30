<script setup lang="ts">
/**
 * 退菜弹窗（未收款划菜 / 已收款售后退菜共用）：
 * - 数量：计件行可选 1..可退上限（默认 1，可一键「全部」）；称重行仅支持整行退；
 * - 金额：只做即时预览，最终以后端按行快照计算为准（退剩余数量时取整、无尾差）；
 * - 原因必填（2-200 字），与后端校验一致，同时写入操作日志/售后记录留痕；
 * - 双人复核：必须填写复核经理 11 位工号 + 4-6 位资金 PIN（与登录密码不同），且不能是操作人本人。
 */
import { computed, nextTick, ref, watch } from "vue";
import { orderNetAmount, type Order, type OrderItem } from "@restaurant/shared";
import { formatMoney, roundMoney } from "@/shared/utils/money";
import { returnedAmountByItem, returnedQuantityByItem, type ItemOpMode } from "../order-item-ops";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
  mode: ItemOpMode;
  order: Order | null;
  item: OrderItem | null;
  /** 当前可退/可划上限（与服务端同口径：原数量 - 已划 - 已售后退） */
  returnable: number;
  submitting: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [payload: { quantity: number; reason: string; employeeNo: string; pin: string }];
}>();

const quantity = ref(1);
const reason = ref("");
/** 原因校验的内联错误：失败时定位到输入框，不再只靠一闪而过的 toast */
const reasonError = ref("");
const reasonInput = ref<HTMLInputElement | null>(null);
const employeeNo = ref("");
const pin = ref("");
const approverError = ref("");

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    quantity.value = 1;
    reason.value = "";
    reasonError.value = "";
    employeeNo.value = "";
    pin.value = "";
    approverError.value = "";
  },
);

watch(reason, () => {
  if (reasonError.value) reasonError.value = "";
});
watch([employeeNo, pin], () => {
  if (approverError.value) approverError.value = "";
});

const isWeighted = computed(() => props.item?.pricingType === "WEIGHTED");
const needsWholeLine = computed(() => isWeighted.value || props.returnable <= 1);
const isVoid = computed(() => props.mode === "void");

const clampedQty = computed(() => {
  if (needsWholeLine.value) return 1;
  const q = Math.round(Number(quantity.value));
  if (!Number.isFinite(q) || q < 1) return 1;
  return Math.min(q, props.returnable);
});

/** 行有效数量 / 有效金额（原快照 - 未收款阶段已划掉的量额） */
const effectiveQty = computed(() => {
  const item = props.item;
  if (!item) return 0;
  return Math.max(0, item.quantity - (item.voidedQuantity ?? 0));
});
const effectiveAmount = computed(() => {
  const item = props.item;
  if (!item) return 0;
  return Math.max(0, roundMoney(item.lineAmount - (item.voidedAmount ?? 0)));
});

/** 即时预览：本次退菜金额、退后本单剩余金额（最终以后端为准） */
const preview = computed(() => {
  const item = props.item;
  const order = props.order;
  if (!item || !order) return { amount: 0, remainingTotal: 0 };
  const q = clampedQty.value;
  if (isVoid.value) {
    const newVoidedQty = (item.voidedQuantity ?? 0) + q;
    const newVoidedAmount =
      newVoidedQty >= item.quantity ? item.lineAmount : roundMoney((item.lineAmount * newVoidedQty) / item.quantity);
    const amount = roundMoney(newVoidedAmount - (item.voidedAmount ?? 0));
    return { amount, remainingTotal: Math.max(0, roundMoney(order.totalAmount - amount)) };
  }
  // 已收款售后退菜：按有效金额/有效数量折算；退完剩余数量时直接取「有效金额 - 已退金额」避免尾差
  const returnedQty = returnedQuantityByItem(order).get(item.id) ?? 0;
  const returnedAmount = returnedAmountByItem(order).get(item.id) ?? 0;
  const remainingQty = Math.max(0, effectiveQty.value - returnedQty);
  const amount =
    q >= remainingQty
      ? roundMoney(effectiveAmount.value - returnedAmount)
      : roundMoney((effectiveAmount.value * q) / effectiveQty.value);
  return { amount, remainingTotal: Math.max(0, roundMoney(orderNetAmount(order) - amount)) };
});

function step(delta: number) {
  if (needsWholeLine.value) return;
  quantity.value = Math.min(props.returnable, Math.max(1, clampedQty.value + delta));
}

function setAll() {
  if (needsWholeLine.value) return;
  quantity.value = props.returnable;
}

function confirm() {
  const text = reason.value.trim();
  if (text.length < 2) {
    reasonError.value =
      text.length === 0 ? "请填写退菜原因（2-200 字）" : "退菜原因至少 2 个字";
    void nextTick(() => reasonInput.value?.focus());
    return;
  }
  reasonError.value = "";
  const no = employeeNo.value.trim();
  const p = pin.value.trim();
  if (!/^\d{11}$/.test(no)) {
    approverError.value = "请输入复核经理 11 位工号";
    return;
  }
  if (!/^\d{4,6}$/.test(p)) {
    approverError.value = "请输入复核经理 4-6 位资金 PIN";
    return;
  }
  approverError.value = "";
  emit("confirm", { quantity: clampedQty.value, reason: text, employeeNo: no, pin: p });
}

const description = computed(() => {
  if (!props.order || !props.item) return "";
  const base = `订单 ${props.order.orderNo} · ${props.item.goodsName}`;
  return isVoid.value
    ? `${base}（${props.item.quantity}${props.item.unit}，可划 ${props.returnable}）。未收款划菜须经理复核，本单应收同步减少；全部退完订单自动取消。已上菜不可走此入口。`
    : `${base}（${props.item.quantity}${props.item.unit}，可退 ${props.returnable}）。已收款订单走售后退款，须经理复核，退款金额按行快照折算并回补库存。`;
});
</script>

<template>
  <ConfirmDialog
    :open="props.open"
    :title="isVoid ? '退菜（未收款划菜）' : '售后退菜（已收款退款）'"
    :description="description"
    :confirm-text="isVoid ? `确认退菜（应收 -${formatMoney(preview.amount)}）` : `确认退菜并退款 ${formatMoney(preview.amount)}`"
    danger
    :loading="props.submitting"
    @update:open="(value) => emit('update:open', value)"
    @confirm="confirm"
  >
    <div class="mt-4 space-y-3">
      <!-- 数量：称重行/单件行整行退；计件多件可选部分数量 -->
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm font-medium">退菜数量</span>
        <div v-if="!needsWholeLine" class="flex items-center gap-2">
          <button
            type="button"
            class="h-9 w-9 rounded-md border text-lg leading-none hover:bg-muted disabled:opacity-40"
            :disabled="props.submitting || clampedQty <= 1"
            @click="step(-1)"
          >
            −
          </button>
          <span class="w-10 text-center text-base font-semibold tabular-nums">{{ clampedQty }}</span>
          <button
            type="button"
            class="h-9 w-9 rounded-md border text-lg leading-none hover:bg-muted disabled:opacity-40"
            :disabled="props.submitting || clampedQty >= props.returnable"
            @click="step(1)"
          >
            +
          </button>
          <button
            type="button"
            class="ml-1 h-9 rounded-md border px-2.5 text-xs hover:bg-muted disabled:opacity-40"
            :disabled="props.submitting || clampedQty >= props.returnable"
            @click="setAll"
          >
            全部 {{ props.returnable }}
          </button>
        </div>
        <span v-else class="text-sm text-muted-foreground">
          {{ isWeighted ? "称重商品仅支持整行退" : `整行退（1${props.item?.unit ?? ""}）` }}
        </span>
      </div>

      <!-- 金额预览（后端为准） -->
      <div class="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs">
        <div>
          <div class="text-muted-foreground">{{ isVoid ? "本单应收减少（预估）" : "本次退款（预估）" }}</div>
          <div class="mt-0.5 text-base font-semibold text-destructive tabular-nums">{{ formatMoney(preview.amount) }}</div>
        </div>
        <div>
          <div class="text-muted-foreground">{{ isVoid ? "退后本单应收" : "退后本单净额" }}</div>
          <div class="mt-0.5 text-base font-semibold tabular-nums">{{ formatMoney(preview.remainingTotal) }}</div>
        </div>
      </div>

      <p v-if="isVoid" class="rounded-md bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
        提示：若门店「落单即出后厨单」，该菜可能已出厨单/在制，请同时口头通知后厨划单。
      </p>

      <!-- 双人复核：操作人提交 + 复核经理本人工号与资金 PIN，防员工/店长自批与吃后退 -->
      <div class="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
        退菜需双人确认：请复核经理输入本人 11 位工号与 4-6 位资金 PIN（与登录密码不同），系统记录
        操作人与复核人；复核人不能是操作人本人。
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium">复核人工号</span>
          <input
            :id="isVoid ? 'void-approver-no' : 'return-approver-no'"
            v-model="employeeNo"
            type="text"
            inputmode="numeric"
            maxlength="11"
            autocomplete="off"
            placeholder="经理 11 位工号"
            class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
            :aria-invalid="Boolean(approverError)"
            :disabled="props.submitting"
          />
        </label>
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium">复核人资金 PIN</span>
          <input
            :id="isVoid ? 'void-approver-pin' : 'return-approver-pin'"
            v-model="pin"
            type="password"
            inputmode="numeric"
            maxlength="6"
            autocomplete="off"
            placeholder="4-6 位数字"
            class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
            :aria-invalid="Boolean(approverError)"
            :disabled="props.submitting"
          />
        </label>
      </div>
      <p v-if="approverError" class="text-xs text-destructive" role="alert">
        {{ approverError }}
      </p>

      <div>
        <label class="mb-1.5 block text-sm font-medium" :for="isVoid ? 'void-reason' : 'return-reason'">
          退菜原因
          <span class="ml-0.5 text-destructive" aria-hidden="true">*</span>
          <span class="sr-only">（必填）</span>
        </label>
        <input
          :id="isVoid ? 'void-reason' : 'return-reason'"
          ref="reasonInput"
          v-model="reason"
          type="text"
          maxlength="200"
          required
          :aria-required="true"
          :aria-invalid="Boolean(reasonError)"
          :aria-describedby="reasonError ? (isVoid ? 'void-reason-error' : 'return-reason-error') : undefined"
          :placeholder="isVoid ? '如：客人临时不要了 / 点错菜（2-200 字）' : '如：菜品质量问题 / 上错菜（2-200 字）'"
          class="h-10 w-full rounded-md border px-3 text-sm outline-none focus-visible:border-ring"
          :class="reasonError ? 'border-destructive focus-visible:border-destructive' : ''"
          :disabled="props.submitting"
          @keydown.enter.prevent="confirm"
        />
        <p
          v-if="reasonError"
          :id="isVoid ? 'void-reason-error' : 'return-reason-error'"
          class="mt-1 text-xs text-destructive"
          role="alert"
        >
          {{ reasonError }}
        </p>
      </div>
    </div>
  </ConfirmDialog>
</template>