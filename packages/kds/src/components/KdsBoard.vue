<script setup lang="ts">
/**
 * KDS 工单看板（共享展示组件）：把顾客订单讲清楚——桌号/菜名/规格/口味/数量/备注/等待时长。
 * 一份展示逻辑，两个部署点（web-management 只读查看、desktop-cashier 第二屏后厨看板）。
 *
 * 布局（2026-12-24 重构）：左宽右窄的一屏两栏。
 * - 宽区（约 3/4）：**按桌聚合**的桌卡，一桌一块，桌内按单列出菜品。后厨按桌上菜，
 *   同一桌的多张单（先吃后付的"落单→加菜"）必须落在同一块，不能散落到网格各处。
 * - 窄栏（约 1/4，竖屏感）：时钟、待做汇总、超时红榜、连接态。后厨抬头就能看到"哪桌该催了"。
 *
 * 纯展示：数据获取、身份、门店来源由宿主注入。组件本身不提供任何状态流转能力——
 * 制作进度变更在门店前台终端完成，两个部署点均只读。
 */
import { computed, onUnmounted, ref } from "vue";
import {
  ORDER_DINE_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  orderItemEffectiveQuantity,
  type Order,
  type OrderItem,
} from "@restaurant/shared";
import {
  groupTicketsByTable,
  isLiveItem,
  ticketTone,
  waitLevel,
  KDS_WAIT_LATE_MINUTES,
  type KdsWaitLevel,
} from "../domain.js";

const props = withDefaults(
  defineProps<{
    tickets: readonly Order[];
    storeName?: string;
    connected?: boolean;
    emptyText?: string;
  }>(),
  { storeName: "", connected: false, emptyText: "暂无待做 · 顾客下单会立刻出现在这里" },
);

const now = ref(Date.now());
const timer = setInterval(() => {
  now.value = Date.now();
}, 15_000);
onUnmounted(() => clearInterval(timer));

const groups = computed(() => groupTicketsByTable(props.tickets, now.value));

/** 外带组标题过长（"外带 0008"），拆成主标题 + 副号，避免挤掉右侧统计 */
const labelParts = (label: string): { main: string; sub: string } => {
  const m = label.match(/^外带\s+(\S+)$/);
  return m ? { main: "外带", sub: m[1]! } : { main: label, sub: "" };
};

const totalTickets = computed(() => groups.value.reduce((sum, g) => sum + g.ticketCount, 0));
const totalPortions = computed(() => groups.value.reduce((sum, g) => sum + g.portionCount, 0));
const maxWait = computed(() => groups.value.reduce((max, g) => Math.max(max, g.waitMinutes), 0));
const lateGroups = computed(() => groups.value.filter((g) => g.level === "late"));
const unpaidGroups = computed(() => groups.value.filter((g) => g.hasUnpaid));

const clock = computed(() => {
  const d = new Date(now.value);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
});
const dateText = computed(() => {
  const d = new Date(now.value);
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
  return `${d.getMonth() + 1}月${d.getDate()}日 ${weekday}`;
});

const hhmm = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** 有效数量文案：称重行显示重量，计数行显示剩余份数（退菜后的量） */
const quantityText = (item: OrderItem): string => {
  if (item.pricingType === "WEIGHTED") return `${item.weight} ${item.unit}`;
  return `× ${orderItemEffectiveQuantity(item)}`;
};

const liveItems = (order: Order): OrderItem[] => (order.items ?? []).filter(isLiveItem);

/** 桌卡左侧色条：按该桌最长等待分级，远处一眼看出哪桌压单 */
const barClass = (level: KdsWaitLevel): string =>
  level === "late" ? "bg-red-500" : level === "warn" ? "bg-amber-400" : "bg-emerald-500";

const waitTextClass = (level: KdsWaitLevel): string =>
  level === "late" ? "text-red-400" : level === "warn" ? "text-amber-400" : "text-emerald-400";

const statusChipClass = (order: Order): string => {
  const t = ticketTone(order.status);
  if (t === "preparing") return "bg-amber-500/20 text-amber-300";
  if (t === "paid") return "bg-sky-500/20 text-sky-300";
  return "bg-zinc-700/50 text-zinc-300";
};

/** 单标题行：状态文案对后厨说人话——未收款单标「未结账」，避免误认为已收 */
const statusText = (order: Order): string =>
  order.status === "CREATED" ? "未结账" : ORDER_STATUS_LABELS[order.status];

</script>

<template>
  <div class="flex h-full min-h-[70vh] w-full bg-zinc-950 text-zinc-100">
    <!-- ============ 宽区：按桌聚合的桌卡 ============ -->
    <main class="flex min-w-0 flex-1 flex-col">
      <header class="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-6 py-3">
        <div class="flex items-baseline gap-3">
          <h1 class="text-2xl font-bold tracking-wide">后厨大屏</h1>
          <p class="text-xs text-zinc-500">
            按桌出菜 · 先到先做<template v-if="storeName"> · {{ storeName }}</template>
          </p>
        </div>
        <div class="flex items-center gap-2 text-xs">
          <span
            class="rounded-full px-2.5 py-1"
            :class="connected ? 'bg-emerald-600/20 text-emerald-400' : 'bg-amber-600/20 text-amber-400'"
          >{{ connected ? "实时在线" : "重连中…" }}</span>
          <span class="rounded-full bg-zinc-800 px-2.5 py-1 text-zinc-400">
            {{ groups.length }} 桌 · {{ totalTickets }} 单 · {{ totalPortions }} 份
          </span>
        </div>
      </header>

      <div v-if="!groups.length" class="flex-1 px-6 py-5">
        <p class="py-24 text-center text-lg text-zinc-600">{{ emptyText }}</p>
      </div>

      <div v-else class="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <!-- 一行尽量并排两桌，末行单桌自动拉通整行：既不留黑洞，也不让卡被拉成空壳 -->
        <div class="flex flex-wrap content-start gap-4">
          <article
            v-for="group in groups"
            :key="group.key"
            class="relative flex min-h-[15rem] min-w-0 flex-1 basis-[34rem] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/80"
            :class="group.level === 'late' ? 'ring-1 ring-red-600/50' : ''"
          >
            <!-- 左侧色条：整桌等待分级 -->
            <span class="absolute inset-y-0 left-0 w-1.5" :class="barClass(group.level)" />

            <!-- 桌头：桌号是第一视觉，后厨 2–3 米外靠它找桌 -->
            <div class="flex items-end justify-between gap-3 border-b border-zinc-800 px-5 py-4 pl-6">
              <div class="flex items-baseline gap-3">
                <span class="text-6xl font-black leading-none tracking-tight">
                  {{ labelParts(group.label).main }}<span
                    v-if="labelParts(group.label).sub"
                    class="ml-2 align-baseline text-3xl font-bold text-zinc-400"
                  >{{ labelParts(group.label).sub }}</span>
                </span>
                <span
                  v-if="group.hasUnpaid"
                  class="rounded border border-amber-500/40 px-1.5 py-0.5 text-[11px] text-amber-400"
                >未结账</span>
              </div>
              <div class="shrink-0 text-right">
                <div class="text-sm font-semibold text-zinc-300">
                  {{ group.ticketCount }} 单 · {{ group.portionCount }} 份
                </div>
                <div class="mt-1 text-sm font-semibold" :class="waitTextClass(group.level)">
                  等待 {{ group.waitMinutes }} 分
                </div>
              </div>
            </div>

            <!-- 桌内按单列菜：同桌上菜顺序 = 单时间升序 -->
            <div class="flex-1 px-5 py-2 pl-6">
              <div
                v-for="order in group.tickets"
                :key="order.id"
                class="border-b border-zinc-800/50 py-2.5 last:border-b-0"
              >
                <div class="mb-1.5 flex items-center justify-between text-[11px] text-zinc-500">
                  <span class="flex items-center gap-2">
                    <span class="rounded px-1.5 py-0.5" :class="statusChipClass(order)">
                      {{ statusText(order) }}
                    </span>
                    <span>{{ hhmm(order.createdAt) }}</span>
                    <span v-if="order.dineType === 'TAKEOUT'" class="text-violet-300">
                      {{ ORDER_DINE_TYPE_LABELS[order.dineType] }}
                    </span>
                  </span>
                  <span class="font-mono text-[10px] text-zinc-600">{{ order.orderNo.slice(-4) }}</span>
                </div>

                <div
                  v-for="item in liveItems(order)"
                  :key="item.id"
                  class="py-1"
                >
                  <div class="flex items-baseline justify-between gap-3">
                    <span class="text-2xl font-bold leading-snug">{{ item.goodsName }}</span>
                    <span class="shrink-0 text-2xl font-bold text-amber-400">{{ quantityText(item) }}</span>
                  </div>
                  <div v-if="item.skuName" class="mt-0.5 text-sm text-sky-300">规格：{{ item.skuName }}</div>
                  <div
                    v-if="item.modifiersSnapshot?.length"
                    class="mt-0.5 text-sm text-violet-300"
                  >口味：{{ item.modifiersSnapshot.map((m) => m.optionName).join(" / ") }}</div>
                  <div
                    v-if="item.remark"
                    class="mt-1 rounded bg-zinc-800 px-2 py-1 text-sm text-orange-300"
                  >备注：{{ item.remark }}</div>
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </main>

    <!-- ============ 窄栏：时钟 / 汇总 / 超时红榜 ============ -->
    <aside
      class="flex w-64 shrink-0 flex-col border-l border-zinc-800 bg-zinc-900/60 2xl:w-72"
    >
      <div class="border-b border-zinc-800 px-4 py-5 text-center">
        <div class="font-mono text-5xl font-bold tabular-nums tracking-tight">{{ clock }}</div>
        <div class="mt-1 text-xs text-zinc-500">{{ dateText }}</div>
      </div>

      <div class="grid grid-cols-3 gap-px border-b border-zinc-800 bg-zinc-800/60 text-center">
        <div class="bg-zinc-900/80 px-1 py-3">
          <div class="text-2xl font-bold tabular-nums">{{ totalTickets }}</div>
          <div class="mt-0.5 text-[10px] text-zinc-500">待做单</div>
        </div>
        <div class="bg-zinc-900/80 px-1 py-3">
          <div class="text-2xl font-bold tabular-nums">{{ totalPortions }}</div>
          <div class="mt-0.5 text-[10px] text-zinc-500">待做份</div>
        </div>
        <div class="bg-zinc-900/80 px-1 py-3">
          <div
            class="text-2xl font-bold tabular-nums"
            :class="waitTextClass(waitLevel(maxWait))"
          >{{ maxWait }}</div>
          <div class="mt-0.5 text-[10px] text-zinc-500">最长等待(分)</div>
        </div>
      </div>

      <div class="flex-1 overflow-y-auto px-4 py-4">
        <h2 class="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-widest text-zinc-500">
          <span class="h-2 w-2 rounded-full bg-red-500" />超时（≥{{ KDS_WAIT_LATE_MINUTES }} 分钟）
        </h2>
        <ul v-if="lateGroups.length" class="space-y-1.5">
          <li
            v-for="group in lateGroups"
            :key="group.key"
            class="flex items-center justify-between rounded-lg bg-red-500/10 px-2.5 py-2"
          >
            <span class="text-sm font-bold text-zinc-100">{{ group.label }}</span>
            <span class="font-mono text-sm font-bold text-red-400">{{ group.waitMinutes }}′</span>
          </li>
        </ul>
        <p v-else class="text-xs text-zinc-600">暂无超时工单</p>

        <h2 class="mb-2 mt-5 text-[11px] font-semibold tracking-widest text-zinc-500">未结账桌台</h2>
        <ul v-if="unpaidGroups.length" class="space-y-1">
          <li
            v-for="group in unpaidGroups"
            :key="group.key"
            class="flex items-center justify-between rounded px-1 py-1 text-xs text-zinc-400"
          >
            <span>{{ group.label }}</span>
            <span class="text-amber-400">{{ group.waitMinutes }}′</span>
          </li>
        </ul>
        <p v-else class="text-xs text-zinc-600">无</p>
      </div>

      <div class="space-y-1 border-t border-zinc-800 px-4 py-3 text-[11px] leading-relaxed text-zinc-500">
        <div class="flex items-center justify-between">
          <span>{{ storeName || "—" }}</span>
          <span :class="connected ? 'text-emerald-500' : 'text-amber-500'">
            {{ connected ? "已连接" : "重连中" }}
          </span>
        </div>
        <p>出餐完成 / 退菜在前台收银台操作，本屏只读。</p>
      </div>
    </aside>
  </div>
</template>
