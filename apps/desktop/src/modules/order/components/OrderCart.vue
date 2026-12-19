<script setup lang="ts">
/**
 * 点单购物车：行数量/重量、备注、小计与落单。
 * 落单按钮按门店「出单时机」显示不同口径：ON_ORDER=落单即出厨单；ON_PAY=收款后出厨单。
 * 会话已结账/非用餐中（locked）时禁止落单，需先由服务员「继续加菜（重新开台）」。
 */
import { computed, ref } from "vue";
import { Trash2 } from "lucide-vue-next";
import type { KitchenPrintTiming } from "@restaurant/shared";
import { cartCount, cartTotal, lineAmount, lineUnitPrice, type CartLine } from "../cart";
import { formatMoney } from "@/shared/utils/money";

const props = defineProps<{
  lines: CartLine[];
  submitting: boolean;
  tableName: string;
  /** 门店级出单时机：落单即出厨单 / 收款后出厨单 */
  printTiming: KitchenPrintTiming;
  /** 会话非用餐中（已结账待清台/已清台等）：不可落单 */
  locked: boolean;
}>();

const emit = defineEmits<{
  "update-line": [line: CartLine];
  "remove-line": [key: string];
  clear: [];
  submit: [remark: string];
}>();

const remark = ref("");
const total = computed(() => cartTotal(props.lines));
const count = computed(() => cartCount(props.lines));

function changeQty(line: CartLine, delta: number) {
  const next = Math.max(0, line.qty + delta);
  if (next === 0) emit("remove-line", line.key);
  else emit("update-line", { ...line, qty: next });
}

function changeWeight(line: CartLine, value: number) {
  emit("update-line", { ...line, weight: Number.isFinite(value) ? Math.max(0, value) : 0 });
}

function changeRemark(line: CartLine, value: string) {
  emit("update-line", { ...line, remark: value });
}

function submit() {
  if (props.locked || props.lines.length === 0 || props.submitting) return;
  emit("submit", remark.value);
  remark.value = "";
}

const submitText = computed(() => {
  if (props.locked) return "已结账，重新开台后可加菜";
  if (props.submitting) return "落单中…";
  if (props.printTiming === "ON_ORDER") return `落单并出后厨单 · ${props.tableName}`;
  return `落单（收款后出厨单） · ${props.tableName}`;
});
</script>

<template>
  <section class="flex max-h-[58%] shrink-0 flex-col border-t bg-card">
    <div class="flex items-center justify-between border-b px-4 py-3">
      <div>
        <span class="text-sm font-semibold">本次点单</span>
        <span class="ml-2 text-xs text-muted-foreground">{{ count }} 件</span>
      </div>
      <button
        v-if="lines.length > 0"
        class="text-xs text-muted-foreground hover:text-destructive"
        @click="emit('clear')"
      >
        清空
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
      <p v-if="lines.length === 0" class="py-8 text-center text-sm text-muted-foreground">
        点击左侧商品加入点单
      </p>
      <div v-else class="space-y-2">
        <div v-for="line in lines" :key="line.key" class="rounded-lg border bg-background p-3">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium">{{ line.goodsName }}</div>
              <div v-if="line.skuName || line.optionNames.length > 0" class="mt-0.5 truncate text-xs text-muted-foreground">
                {{ [line.skuName, ...line.optionNames].filter(Boolean).join(" / ") }}
              </div>
              <div class="mt-0.5 text-xs text-muted-foreground">
                单价 {{ formatMoney(lineUnitPrice(line)) }} / {{ line.unit }}
              </div>
            </div>
            <div class="text-right text-sm font-semibold tabular-nums">{{ formatMoney(lineAmount(line)) }}</div>
          </div>

          <div class="mt-2 flex items-center gap-2">
            <template v-if="line.pricingType === 'WEIGHTED'">
              <input
                :value="line.weight"
                type="number"
                min="0"
                step="0.01"
                class="h-9 w-24 rounded-md border px-2 text-sm"
                @input="changeWeight(line, Number(($event.target as HTMLInputElement).value))"
              />
              <span class="text-xs text-muted-foreground">{{ line.unit }}</span>
            </template>
            <template v-else>
              <button
                class="h-9 w-9 rounded-md border text-lg leading-none hover:bg-muted"
                @click="changeQty(line, -1)"
              >
                −
              </button>
              <span class="w-8 text-center text-base font-semibold tabular-nums">{{ line.qty }}</span>
              <button
                class="h-9 w-9 rounded-md border text-lg leading-none hover:bg-muted"
                @click="changeQty(line, 1)"
              >
                +
              </button>
            </template>
            <input
              :value="line.remark"
              type="text"
              maxlength="100"
              placeholder="口味/忌口备注"
              class="h-9 min-w-0 flex-1 rounded-md border px-2 text-xs"
              @input="changeRemark(line, ($event.target as HTMLInputElement).value)"
            />
            <button class="rounded-md p-2 text-muted-foreground hover:bg-red-50 hover:text-destructive" @click="emit('remove-line', line.key)">
              <Trash2 class="size-4" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="space-y-2 border-t p-4">
      <input
        v-model="remark"
        type="text"
        maxlength="200"
        placeholder="整单备注（可选）"
        class="h-9 w-full rounded-md border px-3 text-sm"
      />
      <div class="flex items-center justify-between">
        <span class="text-sm text-muted-foreground">合计（以后端计算为准）</span>
        <span class="text-2xl font-semibold tabular-nums">{{ formatMoney(total) }}</span>
      </div>
      <button
        :disabled="locked || lines.length === 0 || submitting"
        class="h-12 w-full rounded-lg bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50"
        @click="submit"
      >
        {{ submitText }}
      </button>
      <p v-if="locked" class="text-center text-xs text-amber-700">
        本桌已结账（待清台）：顾客临时加菜请点上方「继续加菜（重新开台）」，加完需重新收款结账
      </p>
    </div>
  </section>
</template>
