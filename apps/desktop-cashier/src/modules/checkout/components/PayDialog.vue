<script setup lang="ts">
/**
 * 收款弹窗：支付方式 + 实收金额（数字键盘 / 快捷金额）+ 找零预览。
 * 一单一次全额收款，收款人由服务端按当前登录人快照；找零以服务端计算为准。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { toast } from "vue-sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@restaurant/ui";
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  requiresChannelTxn,
  type Order,
  type PaymentMethod,
} from "@restaurant/shared";
import { calcChange, formatAmount, formatMoney, isPaymentSufficient } from "@/shared/utils/money";
import { orderApi } from "@/modules/order/api/order.api";
import { useSettlementLockStore } from "@/stores/settlement-lock.store";

const props = defineProps<{
  open: boolean;
  order: Order | null;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  paid: [];
}>();

const settlementLock = useSettlementLockStore();
const dayLocked = computed(() => settlementLock.isLocked);

const method = ref<PaymentMethod>("CASH");
const receivedText = ref("0");
const submitting = ref(false);
/** 渠道交易流水号（微信/支付宝/银行卡必填，其他非现金方式选填；现金不使用） */
const channelTxnNo = ref("");

watch(
  () => props.open,
  (open) => {
    if (open) window.addEventListener("keydown", onKeydown);
    else window.removeEventListener("keydown", onKeydown);
    if (!open || !props.order) return;
    method.value = "CASH";
    receivedText.value = formatAmount(props.order.totalAmount);
    channelTxnNo.value = "";
  },
);
onUnmounted(() => window.removeEventListener("keydown", onKeydown));

const isCash = computed(() => method.value === "CASH");
const channelTxnRequired = computed(() => requiresChannelTxn(method.value));
const channelTxnTrimmed = computed(() => channelTxnNo.value.trim());
const channelTxnTooLong = computed(() => channelTxnTrimmed.value.length > 64);
/** 渠道流水号是否已满足提交条件：必填方式须非空；任何方式不得超过 64 字 */
const channelTxnOk = computed(
  () => !channelTxnTooLong.value && (!channelTxnRequired.value || channelTxnTrimmed.value.length > 0),
);
const total = computed(() => props.order?.totalAmount ?? 0);
const received = computed(() => {
  if (!isCash.value) return total.value;
  const value = Number(receivedText.value);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
});
const change = computed(() => calcChange(received.value, total.value));
const sufficient = computed(() => isPaymentSufficient(received.value, total.value));
const canSubmit = computed(
  () =>
    Boolean(props.order) &&
    sufficient.value &&
    received.value > 0 &&
    channelTxnOk.value &&
    !submitting.value &&
    !dayLocked.value,
);

function chooseMethod(next: PaymentMethod) {
  if (next !== method.value) channelTxnNo.value = "";
  method.value = next;
  if (next !== "CASH") receivedText.value = formatAmount(total.value);
}

function pressKey(key: string) {
  if (!isCash.value) return;
  let text = receivedText.value === "0" ? "" : receivedText.value;
  if (key === "backspace") {
    text = text.slice(0, -1);
  } else if (key === "clear") {
    text = "";
  } else if (key === ".") {
    if (!text.includes(".")) text = `${text || "0"}.`;
  } else {
    if (text.includes(".") && (text.split(".")[1]?.length ?? 0) >= 2) return;
    if (text.replace(".", "").length >= 7) return;
    text += key;
  }
  receivedText.value = text === "" ? "0" : text;
}

function quickAmount(amount: number) {
  if (!isCash.value) return;
  receivedText.value = formatAmount(amount);
}

const quickAmounts = computed(() => {
  const base = total.value;
  const options = new Set<number>([base, Math.ceil(base / 10) * 10, 50, 100, 200]);
  return Array.from(options)
    .filter((n) => n >= base && n <= 9999)
    .sort((a, b) => a - b)
    .slice(0, 5);
});

async function submit() {
  if (dayLocked.value) {
    toast.error(settlementLock.lockedHint || "今日已日结锁定，不可收款");
    return;
  }
  if (!props.order || !canSubmit.value) return;
  submitting.value = true;
  try {
    const result = await orderApi.pay(props.order.id, {
      paymentMethod: method.value,
      receivedAmount: received.value,
      ...(!isCash.value && channelTxnTrimmed.value ? { channelTxnNo: channelTxnTrimmed.value } : {}),
    });
    const changeText = result.changeAmount ? `，找零 ${formatMoney(result.changeAmount)}` : "";
    toast.success(`已收款 ${formatMoney(result.totalAmount)}（${PAYMENT_METHOD_LABELS[method.value]}）${changeText}`);
    emit("paid");
    emit("update:open", false);
  } catch {
    // 请求层统一提示
  } finally {
    submitting.value = false;
  }
}

/**
 * 物理键盘快捷输入（收银高频场景）：
 * 数字 / 小数点 / 退格录入实收，回车确认，Esc 由 Dialog 组件关闭。
 * 非现金方式已按应收全额收款，不接管数字键，避免误改金额。
 */
function onKeydown(event: KeyboardEvent): void {
  if (!props.open || submitting.value) return;
  if (event.key === "Enter") {
    // 阻止焦点在按钮上时的默认 click，避免一次回车触发两次动作
    event.preventDefault();
    void submit();
    return;
  }
  if (!isCash.value) return;
  if (/^[0-9]$/.test(event.key) || event.key === ".") {
    event.preventDefault();
    pressKey(event.key);
  } else if (event.key === "Backspace") {
    event.preventDefault();
    pressKey("backspace");
  }
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="sm:max-w-[540px]">
      <DialogHeader>
        <DialogTitle>收款 · {{ props.order?.orderNo }}</DialogTitle>
        <DialogDescription>应收 {{ formatMoney(total) }} · 一单一次全额收款</DialogDescription>
      </DialogHeader>

      <div class="space-y-4 py-1">
        <p v-if="dayLocked" class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {{ settlementLock.lockedHint }}
        </p>
        <div>
          <div class="mb-2 text-sm font-medium">支付方式</div>
          <div class="grid grid-cols-5 gap-2">
            <button
              v-for="item in PAYMENT_METHODS"
              :key="item"
              type="button"
              class="h-12 rounded-lg border text-sm font-medium"
              :class="method === item ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'"
              @click="chooseMethod(item)"
            >
              {{ PAYMENT_METHOD_LABELS[item] }}
            </button>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="rounded-lg border bg-muted/40 p-3">
            <div class="text-xs text-muted-foreground">实收金额</div>
            <div class="mt-1 text-2xl font-semibold tabular-nums">
              {{ formatMoney(received) }}
            </div>
          </div>
          <div class="rounded-lg border p-3" :class="sufficient ? 'bg-emerald-50' : 'bg-red-50'">
            <div class="text-xs text-muted-foreground">找零</div>
            <div class="mt-1 text-2xl font-semibold tabular-nums" :class="sufficient ? 'text-emerald-700' : 'text-red-600'">
              {{ sufficient ? formatMoney(change) : `还差 ${formatMoney(Math.abs(change))}` }}
            </div>
          </div>
        </div>

        <template v-if="isCash">
          <div class="flex flex-wrap gap-2">
            <button
              v-for="amount in quickAmounts"
              :key="amount"
              type="button"
              class="h-10 rounded-lg border px-4 text-sm font-medium hover:bg-muted"
              @click="quickAmount(amount)"
            >
              {{ amount === total ? "刚好" : amount }} · {{ formatMoney(amount) }}
            </button>
          </div>
          <div class="grid grid-cols-3 gap-2">
            <button
              v-for="key in ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'backspace']"
              :key="key"
              type="button"
              class="h-12 rounded-lg border text-lg font-medium hover:bg-muted active:scale-[0.98]"
              @click="pressKey(key)"
            >
              {{ key === "backspace" ? "⌫" : key }}
            </button>
          </div>
          <button type="button" class="h-9 w-full rounded-lg border text-sm hover:bg-muted" @click="pressKey('clear')">
            清空重输
          </button>
          <p class="text-center text-xs text-muted-foreground">
            可直接用键盘输入数字与小数点，回车收款，Esc 取消
          </p>
        </template>
        <div v-else class="space-y-2">
          <label class="block text-sm font-medium" for="pay-channel-txn-no">渠道流水号</label>
          <input
            id="pay-channel-txn-no"
            v-model="channelTxnNo"
            type="text"
            maxlength="64"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            class="h-11 w-full rounded-lg border px-3 text-sm"
            :placeholder="channelTxnRequired ? '输入/扫描渠道交易流水号（必填）' : '选填，用于日结对账'"
          />
          <p class="text-xs" :class="channelTxnTooLong ? 'text-red-600' : 'text-muted-foreground'">
            {{
              channelTxnTooLong
                ? "渠道流水号最长 64 位"
                : channelTxnRequired
                  ? "微信 / 支付宝 / 银行卡收款须登记渠道流水号，供日结对账清单与渠道账单逐笔核对。"
                  : "其他方式可按需登记渠道流水号；不填不影响收款。"
            }}
          </p>
          <p class="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            非现金方式按应收全额收款，无找零；收款人记录为当前登录账号。
          </p>
        </div>
      </div>

      <div class="flex justify-end gap-2">
        <button type="button" class="h-11 rounded-lg border px-4 text-sm" @click="emit('update:open', false)">
          取消
        </button>
        <button
          type="button"
          :disabled="!canSubmit"
          class="h-11 rounded-lg bg-primary px-8 text-base font-semibold text-primary-foreground disabled:opacity-50"
          @click="submit"
        >
          {{ submitting ? "收款中…" : `确认收款 ${formatMoney(total)}` }}
        </button>
      </div>
    </DialogContent>
  </Dialog>
</template>
