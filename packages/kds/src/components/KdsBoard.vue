<script setup lang="ts">
/**
 * KDS 工单看板（共享展示组件）：把顾客订单讲清楚——菜名/规格/口味/数量/备注/桌号/等待时长。
 * 一份展示逻辑，两个部署点（web-management 只读查看、desktop-cashier 第二屏后厨看板）。
 *
 * 纯展示：数据获取、身份、门店来源由宿主注入；接单/出餐通过可选 emit 暴露，
 * 宿主不传 showActions 就不显示按钮——当前两个部署点均为只读展示，操作权在门店前台终端。
 */
import { computed, onUnmounted, ref } from "vue";
import {
  ORDER_DINE_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  type KdsTicketStatus,
  type Order,
} from "@restaurant/shared";
import { ticketTone, waitMinutes } from "../domain.js";

const props = withDefaults(
  defineProps<{
    tickets: readonly Order[];
    storeName?: string;
    connected?: boolean;
    /** 是否显示接单/出餐按钮：默认只读不显示；两端均不传，操作在门店前台终端完成 */
    showActions?: boolean;
    emptyText?: string;
  }>(),
  { storeName: "", connected: false, showActions: false, emptyText: "暂无待制作工单" },
);

const emit = defineEmits<{
  /** 接单/出餐流转：宿主自行调 API 并处理反馈 */
  operate: [orderId: string, status: KdsTicketStatus | "COMPLETED", orderNo: string];
}>();

const now = ref(Date.now());
const timer = setInterval(() => {
  now.value = Date.now();
}, 30_000);
onUnmounted(() => clearInterval(timer));

const wait = (order: Order): number => waitMinutes(order, now.value);
const tone = (order: Order) => ticketTone(order.status);
const borderClass = (order: Order): string =>
  tone(order) === "preparing" ? "border-amber-600" : "border-zinc-700";
const statusClass = (order: Order): string => {
  const t = tone(order);
  return t === "preparing"
    ? "bg-amber-600/20 text-amber-400"
    : t === "paid"
      ? "bg-sky-600/20 text-sky-400"
      : "bg-zinc-700/40 text-zinc-300";
};

const total = computed(() => props.tickets.length);
</script>

<template>
  <div class="min-h-screen bg-zinc-950 p-5 text-zinc-100">
    <header class="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
      <div>
        <h1 class="text-2xl font-bold tracking-wide">后厨大屏</h1>
        <p class="mt-0.5 text-xs text-zinc-500">
          已收款与制作中的工单 · 读下单快照<template v-if="storeName"> · {{ storeName }}</template>
        </p>
      </div>
      <div class="flex items-center gap-3 text-sm">
        <span
          class="rounded px-2 py-1 text-xs"
          :class="connected ? 'bg-emerald-600/20 text-emerald-400' : 'bg-amber-600/20 text-amber-400'"
        >{{ connected ? "实时在线" : "重连中…" }}</span>
        <span class="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-400">{{ storeName || "—" }}</span>
        <span class="text-xs text-zinc-500">待处理 {{ total }} 单</span>
      </div>
    </header>

    <p v-if="!tickets.length" class="py-24 text-center text-zinc-600">{{ emptyText }}</p>

    <div v-else class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      <article
        v-for="order in tickets"
        :key="order.id"
        class="flex flex-col overflow-hidden rounded-xl border bg-zinc-900"
        :class="borderClass(order)"
      >
        <div class="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div>
            <div class="font-mono text-sm font-bold">{{ order.orderNo }}</div>
            <div class="mt-0.5 text-xs text-zinc-500">
              {{ ORDER_DINE_TYPE_LABELS[order.dineType] }}<template v-if="order.tableNo"> · {{ order.tableNo }}</template>
              · 等待 {{ wait(order) }} 分钟
            </div>
          </div>
          <span class="rounded px-2 py-1 text-xs" :class="statusClass(order)">
            {{ ORDER_STATUS_LABELS[order.status] }}
          </span>
        </div>

        <div class="flex-1 divide-y divide-zinc-800/60 px-4 py-2">
          <div v-for="item in order.items" :key="item.id" class="py-2">
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-base font-semibold">{{ item.goodsName }}</span>
              <span class="shrink-0 text-sm text-amber-400">
                {{ item.pricingType === "WEIGHTED" ? `${item.weight} ${item.unit}` : `× ${item.quantity}` }}
              </span>
            </div>
            <div v-if="item.skuName" class="mt-0.5 text-xs text-sky-300">规格：{{ item.skuName }}</div>
            <div v-if="item.modifiersSnapshot?.length" class="mt-0.5 text-xs text-violet-300">
              口味：{{ item.modifiersSnapshot.map((m) => m.optionName).join(" / ") }}
            </div>
            <div v-if="item.remark" class="mt-0.5 rounded bg-zinc-800 px-2 py-1 text-xs text-orange-300">
              备注：{{ item.remark }}
            </div>
          </div>
        </div>

        <div v-if="showActions" class="border-t border-zinc-800 p-3">
          <button
            v-if="order.status === 'PAID'"
            class="h-11 w-full rounded-md bg-sky-600 text-sm font-semibold text-white hover:bg-sky-500"
            @click="emit('operate', order.id, 'PREPARING', order.orderNo)"
          >接单 · 开始制作</button>
          <button
            v-else-if="order.status === 'PREPARING'"
            class="h-11 w-full rounded-md bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-500"
            @click="emit('operate', order.id, 'COMPLETED', order.orderNo)"
          >出餐完成</button>
        </div>
      </article>
    </div>
  </div>
</template>
