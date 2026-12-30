<script setup lang="ts">
/**
 * 本会话订单列表：按单展示快照、状态与售后记录；
 * - 未收款（CREATED）单：行级「退菜」= 划菜（减应收），整单可取消；
 * - 已收款单：收银线（店长/经理）可行级「退菜退款」或整单退款，记录在订单售后明细里；
 * 金额展示：已收款订单显示净额（原额 - 已退/已减），未收款显示当前应收。
 */
import { computed } from "vue";
import {
  ORDER_ADJUSTMENT_TYPE_LABELS,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  orderAdjustmentTotal,
  orderItemEffectiveAmount,
  orderItemEffectiveQuantity,
  orderNetAmount,
  type Order,
  type OrderItem,
  type OrderStatus,
} from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { formatTime } from "@/shared/utils/date";
import { returnableQuantity, returnedQuantityByItem } from "../order-item-ops";
import { isPendingWeightItem } from "../order-weight";

const props = defineProps<{
  orders: Order[];
  cancellingId: string | null;
  /** 前厅（pos:floor:write）：可对未收款订单划菜/取消 */
  canVoid: boolean;
  /** 收银线（pos:cashier:write）：可对已收款订单售后退菜/整单退款 */
  canAdjust: boolean;
  /** 前厅/收银：可对未收款未上菜的称重行录入金额 */
  canWeigh?: boolean;
}>();

const emit = defineEmits<{
  cancel: [order: Order];
  "void-item": [order: Order, item: OrderItem];
  "return-item": [order: Order, item: OrderItem];
  "weigh-item": [order: Order, item: OrderItem];
  refund: [order: Order];
}>();

const statusClass: Record<OrderStatus, string> = {
  CREATED: "bg-amber-100 text-amber-800",
  PAID: "bg-emerald-100 text-emerald-700",
  PREPARING: "bg-blue-100 text-blue-700",
  COMPLETED: "bg-muted text-muted-foreground",
  CANCELLED: "bg-muted text-muted-foreground line-through",
};

/** 订单 → 各行已售后退数量（用于判断是否还有可退数量） */
const returnedMap = computed(() => {
  const map = new Map<string, Map<string, number>>();
  for (const order of props.orders) map.set(order.id, returnedQuantityByItem(order));
  return map;
});

function isFullyVoided(item: OrderItem): boolean {
  return orderItemEffectiveQuantity(item) <= 0;
}

function qtyText(item: OrderItem): string {
  if (item.pricingType === "WEIGHTED") {
    if (isPendingWeightItem(item)) return "待称重";
    return `${item.weight}${item.unit}`;
  }
  return `${orderItemEffectiveQuantity(item)}${item.unit}`;
}

function paidStatus(order: Order): boolean {
  return order.status === "PAID" || order.status === "PREPARING" || order.status === "COMPLETED";
}

function returnedQty(order: Order, item: OrderItem): number {
  return returnedMap.value.get(order.id)?.get(item.id) ?? 0;
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto p-3">
    <p v-if="orders.length === 0" class="py-10 text-center text-sm text-muted-foreground">
      本会话还没有订单，先从左侧点单落单
    </p>
    <div v-else class="space-y-2.5">
      <article
        v-for="order in orders"
        :key="order.id"
        class="rounded-lg border bg-card p-3"
        :class="order.status === 'CANCELLED' ? 'opacity-60' : ''"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-sm font-semibold">{{ order.orderNo }}</span>
            <span class="rounded px-1.5 py-0.5 text-[11px] font-medium" :class="statusClass[order.status]">
              {{ ORDER_STATUS_LABELS[order.status] }}
            </span>
            <span
              v-if="order.source && order.source !== 'STAFF'"
              class="rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-medium text-sky-800"
              title="顾客扫描桌码自助下单，员工端仅可查看/收款/操作退菜"
            >
              {{ ORDER_SOURCE_LABELS[order.source] }}
            </span>
          </div>
          <span class="text-xs text-muted-foreground">{{ formatTime(order.createdAt) }}</span>
        </div>

        <ul class="mt-2 space-y-1.5">
          <li v-for="item in order.items ?? []" :key="item.id" class="flex items-start justify-between gap-2 text-xs">
            <div class="min-w-0 flex-1">
              <div>
                <span :class="isFullyVoided(item) ? 'text-muted-foreground line-through' : 'font-medium'">{{ item.goodsName }}</span>
                <span v-if="item.skuName" class="text-muted-foreground"> / {{ item.skuName }}</span>
                <span v-if="item.modifiersSnapshot.length > 0" class="text-muted-foreground">
                  / {{ item.modifiersSnapshot.map((m) => m.optionName).join("、") }}
                </span>
                <span class="ml-1 text-muted-foreground">× {{ qtyText(item) }}</span>
                <span
                  v-if="isPendingWeightItem(item) && !isFullyVoided(item)"
                  class="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-800"
                >
                  待录入称重金额
                </span>
                <span
                  v-if="(item.voidedQuantity ?? 0) > 0"
                  class="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-800"
                >
                  {{ isFullyVoided(item) ? "已退整行" : `已退×${item.voidedQuantity}` }}
                </span>
                <span
                  v-if="returnedQty(order, item) > 0"
                  class="ml-1 rounded bg-rose-100 px-1 py-0.5 text-[10px] text-rose-700"
                >
                  售后已退×{{ returnedQty(order, item) }}
                </span>
                <span
                  v-if="item.servedAt"
                  class="ml-1 rounded bg-emerald-100 px-1 py-0.5 text-[10px] text-emerald-700"
                >
                  已上菜
                </span>
              </div>
              <div v-if="item.voidReason" class="text-[11px] text-amber-700">退菜原因：{{ item.voidReason }}</div>
              <div v-if="item.remark" class="text-[11px] text-amber-700">备注：{{ item.remark }}</div>
            </div>
            <div class="shrink-0 text-right">
              <div
                class="tabular-nums"
                :class="
                  isFullyVoided(item)
                    ? 'text-muted-foreground line-through'
                    : isPendingWeightItem(item)
                      ? 'text-amber-700'
                      : ''
                "
              >
                {{ isPendingWeightItem(item) && !isFullyVoided(item) ? "待称重" : formatMoney(orderItemEffectiveAmount(item)) }}
              </div>
              <button
                v-if="
                  canWeigh &&
                  order.status === 'CREATED' &&
                  !item.servedAt &&
                  !isFullyVoided(item) &&
                  isPendingWeightItem(item)
                "
                class="mt-0.5 text-[11px] font-medium text-primary hover:underline"
                @click="emit('weigh-item', order, item)"
              >
                录入称重金额
              </button>
              <button
                v-if="canVoid && order.status === 'CREATED' && !item.servedAt && !isFullyVoided(item)"
                class="mt-0.5 text-[11px] text-destructive hover:underline"
                @click="emit('void-item', order, item)"
              >
                退菜
              </button>
              <button
                v-else-if="canAdjust && paidStatus(order) && returnableQuantity(order, item) > 0"
                class="mt-0.5 text-[11px] text-destructive hover:underline"
                @click="emit('return-item', order, item)"
              >
                退菜退款
              </button>
            </div>
          </li>
        </ul>

        <!-- 已收款订单的售后明细（退款/退菜/折扣）：谁、为什么、退了多少 -->
        <div
          v-if="(order.adjustments?.length ?? 0) > 0"
          class="mt-2 space-y-1 border-t border-dashed pt-1.5"
        >
          <div
            v-for="adj in order.adjustments"
            :key="adj.id"
            class="flex items-start justify-between gap-2 text-[11px] text-muted-foreground"
          >
            <span class="min-w-0 flex-1">
              <span class="rounded bg-muted px-1 py-0.5 text-foreground">{{ ORDER_ADJUSTMENT_TYPE_LABELS[adj.type] }}</span>
              {{ adj.reason }} · {{ adj.operatorName }}
              <template v-if="adj.type === 'RETURN_ITEM' && adj.items && adj.items.length > 0">
                （{{ adj.items.map((l) => `${l.goodsName}×${l.quantity}`).join("、") }}）
              </template>
            </span>
            <span class="shrink-0 text-destructive tabular-nums">-{{ formatMoney(adj.amount) }}</span>
          </div>
        </div>

        <div class="mt-2 flex items-center justify-between gap-2 border-t pt-2">
          <div class="flex min-w-0 items-center gap-2">
            <button
              v-if="order.status === 'CREATED'"
              class="shrink-0 text-xs text-destructive hover:underline disabled:opacity-50"
              :disabled="cancellingId === order.id"
              @click="emit('cancel', order)"
            >
              {{ cancellingId === order.id ? "取消中…" : "取消订单" }}
            </button>
            <button
              v-else-if="canAdjust && paidStatus(order) && orderNetAmount(order) > 0"
              class="shrink-0 text-xs text-muted-foreground hover:text-destructive hover:underline"
              @click="emit('refund', order)"
            >
              整单退款
            </button>
            <span class="truncate text-[11px] text-muted-foreground">
              {{ order.paidByName ? `收款：${order.paidByName}` : "" }}
            </span>
          </div>
          <div class="shrink-0 text-right">
            <div
              class="text-sm font-semibold tabular-nums"
              :class="order.status === 'CANCELLED' ? 'text-muted-foreground line-through' : ''"
            >
              {{ formatMoney(order.status === "CANCELLED" ? order.totalAmount : orderNetAmount(order)) }}
            </div>
            <div v-if="orderAdjustmentTotal(order.adjustments) > 0" class="text-[10px] text-muted-foreground">
              原 {{ formatMoney(order.totalAmount) }} · 已退/减 {{ formatMoney(orderAdjustmentTotal(order.adjustments)) }}
            </div>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>