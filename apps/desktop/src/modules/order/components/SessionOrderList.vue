<script setup lang="ts">
/** 本会话订单列表：按单展示快照与状态；未收款订单可取消（退菜最小形态，D3） */
import { ORDER_STATUS_LABELS, type Order, type OrderStatus } from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { formatTime } from "@/shared/utils/date";

defineProps<{
  orders: Order[];
  cancellingId: string | null;
}>();

const emit = defineEmits<{ cancel: [order: Order] }>();

const statusClass: Record<OrderStatus, string> = {
  CREATED: "bg-amber-100 text-amber-800",
  PAID: "bg-emerald-100 text-emerald-700",
  PREPARING: "bg-blue-100 text-blue-700",
  COMPLETED: "bg-muted text-muted-foreground",
  CANCELLED: "bg-muted text-muted-foreground line-through",
};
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
          </div>
          <span class="text-xs text-muted-foreground">{{ formatTime(order.createdAt) }}</span>
        </div>

        <ul class="mt-2 space-y-1">
          <li v-for="item in order.items ?? []" :key="item.id" class="flex items-start justify-between gap-2 text-xs">
            <div class="min-w-0 flex-1">
              <span class="font-medium">{{ item.goodsName }}</span>
              <span v-if="item.skuName" class="text-muted-foreground"> / {{ item.skuName }}</span>
              <span v-if="item.modifiersSnapshot.length > 0" class="text-muted-foreground">
                / {{ item.modifiersSnapshot.map((m) => m.optionName).join("、") }}
              </span>
              <span class="ml-1 text-muted-foreground">
                ×
                <template v-if="item.pricingType === 'WEIGHTED'">{{ item.weight }}{{ item.unit }}</template>
                <template v-else>{{ item.quantity }}{{ item.unit }}</template>
              </span>
              <div v-if="item.remark" class="text-[11px] text-amber-700">备注：{{ item.remark }}</div>
            </div>
            <span class="shrink-0 tabular-nums">{{ formatMoney(item.lineAmount) }}</span>
          </li>
        </ul>

        <div class="mt-2 flex items-center justify-between border-t pt-2">
          <button
            v-if="order.status === 'CREATED'"
            class="text-xs text-destructive hover:underline disabled:opacity-50"
            :disabled="cancellingId === order.id"
            @click="emit('cancel', order)"
          >
            {{ cancellingId === order.id ? "取消中…" : "取消订单" }}
          </button>
          <span v-else class="text-[11px] text-muted-foreground">
            {{ order.paidByName ? `收款：${order.paidByName}` : "" }}
          </span>
          <span class="text-sm font-semibold tabular-nums">{{ formatMoney(order.totalAmount) }}</span>
        </div>
      </article>
    </div>
  </div>
</template>
