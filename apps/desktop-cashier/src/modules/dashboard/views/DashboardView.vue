<script setup lang="ts">
/**
 * 经营概况（收银台主页，D10）：日频最小集、口径与 web 经营概览同源。
 * KPI：当日实收销售额 / 订单数 / 客单价 / 退款退菜额 / 进行中桌台 / 未收款应收合计；
 * 结构：热销 TOP5 + 近 7 日迷你趋势；空数据显式零值，不造假数；60 秒轻轮询。
 * STAFF 不可见（路由 meta.permissions 引用 POS_ACCESS_PERMISSION.dashboard）。
 */
import { computed } from "vue";
import { useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import { formatMoney } from "@/shared/utils/money";
import { recentDateRange, todayIsoDate } from "@/shared/utils/date";
import { usePosStore } from "@/stores/pos.store";
import { reportApi } from "../api/report.api";
import { tableSessionApi } from "@/modules/session/api/session.api";

const posStore = usePosStore();
const router = useRouter();
const storeId = computed(() => posStore.storeId);

const today = computed(() => todayIsoDate());
const todayReportQuery = useQuery({
  queryKey: computed(() => ["dashboard-sales-today", storeId.value, today.value]),
  queryFn: () =>
    reportApi.sales({
      startDate: today.value,
      endDate: today.value,
      storeId: storeId.value,
      granularity: "DAY",
    }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 60_000,
});

const weekRange = computed(() => recentDateRange(7));
const weekReportQuery = useQuery({
  queryKey: computed(() => ["dashboard-sales-week", storeId.value, weekRange.value.startDate]),
  queryFn: () =>
    reportApi.sales({
      startDate: weekRange.value.startDate,
      endDate: weekRange.value.endDate,
      storeId: storeId.value,
      granularity: "DAY",
    }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 60_000,
});

const openSessionsQuery = useQuery({
  queryKey: computed(() => ["table-sessions", storeId.value, "OPEN"]),
  queryFn: () => tableSessionApi.list({ storeId: storeId.value, status: "OPEN" }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 60_000,
});

const summary = computed(() => todayReportQuery.data.value?.summary ?? null);
const openSessions = computed(() => openSessionsQuery.data.value ?? []);
const unpaidReceivable = computed(() =>
  openSessions.value.reduce((sum, session) => sum + session.unpaidAmount, 0),
);
const unpaidOrderCount = computed(() =>
  openSessions.value.reduce((sum, session) => sum + session.unpaidCount, 0),
);

const kpis = computed(() => [
  {
    label: "当日实收销售额",
    value: formatMoney(summary.value?.totalAmount ?? 0),
    hint: "已收款订单金额",
    to: null as string | null,
  },
  {
    label: "订单数",
    value: String(summary.value?.orderCount ?? 0),
    hint: "当日已收款订单",
    to: "tables",
  },
  {
    label: "客单价",
    value: formatMoney(summary.value?.averageOrderAmount ?? 0),
    hint: "实收销售额 / 订单数",
    to: null,
  },
  {
    label: "退款 / 退菜额",
    value: formatMoney(summary.value?.refundAmount ?? 0),
    hint: "按登记时间计入",
    to: null,
  },
  {
    label: "进行中桌台",
    value: String(openSessions.value.length),
    hint: "OPEN 会话数",
    to: "tables",
  },
  {
    label: "未收款应收合计",
    value: formatMoney(unpaidReceivable.value),
    hint: `${unpaidOrderCount.value} 张未收款订单`,
    to: "tables",
  },
]);

const topGoods = computed(() => (todayReportQuery.data.value?.byGoods ?? []).slice(0, 5));
const trend = computed(() => weekReportQuery.data.value?.trend ?? []);
const trendMax = computed(() =>
  Math.max(1, ...trend.value.map((point) => point.totalAmount)),
);

const loading = computed(
  () => todayReportQuery.isPending.value || weekReportQuery.isPending.value || openSessionsQuery.isPending.value,
);
const hasError = computed(
  () => todayReportQuery.isError.value || weekReportQuery.isError.value || openSessionsQuery.isError.value,
);

function go(to: string | null) {
  if (to) void router.push({ name: to });
}
</script>

<template>
  <div class="flex h-full flex-col gap-4 overflow-y-auto p-5">
    <header class="flex items-center justify-between">
      <div>
        <h1 class="text-xl font-semibold">经营概况</h1>
        <p class="text-xs text-muted-foreground">
          {{ today }} · 口径与后台经营报表同源 · 每 60 秒刷新
        </p>
      </div>
      <button
        class="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        @click="todayReportQuery.refetch(); weekReportQuery.refetch(); openSessionsQuery.refetch()"
      >
        刷新
      </button>
    </header>

    <p v-if="!storeId" class="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
      请先在右上角选择门店
    </p>
    <p v-else-if="hasError" class="rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">
      经营数据加载失败，请确认服务地址与账号权限后重试
    </p>

    <template v-else>
      <!-- KPI 卡片 -->
      <div class="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">
        <button
          v-for="kpi in kpis"
          :key="kpi.label"
          class="rounded-xl border bg-card p-4 text-left shadow-xs transition-colors"
          :class="kpi.to ? 'hover:border-primary/40 hover:bg-primary/[0.02]' : 'cursor-default'"
          @click="go(kpi.to)"
        >
          <div class="text-xs text-muted-foreground">{{ kpi.label }}</div>
          <div class="mt-2 text-2xl font-semibold tabular-nums">
            <span v-if="loading" class="text-muted-foreground">—</span>
            <span v-else>{{ kpi.value }}</span>
          </div>
          <div class="mt-1 text-[11px] text-muted-foreground">{{ kpi.hint }}</div>
        </button>
      </div>

      <div class="grid min-h-0 flex-1 grid-cols-1 gap-4 xl:grid-cols-2">
        <!-- 热销 TOP5 -->
        <section class="rounded-xl border bg-card p-5">
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-sm font-semibold">今日热销 TOP5</h2>
            <span class="text-xs text-muted-foreground">按原始销售额</span>
          </div>
          <p v-if="topGoods.length === 0" class="py-10 text-center text-sm text-muted-foreground">
            今日暂无已收款商品
          </p>
          <ol v-else class="space-y-2">
            <li
              v-for="(item, index) in topGoods"
              :key="item.goodsName"
              class="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2.5"
            >
              <span
                class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                :class="index === 0 ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground'"
              >
                {{ index + 1 }}
              </span>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium">{{ item.goodsName }}</div>
                <div class="text-xs text-muted-foreground">
                  <template v-if="item.quantity > 0">{{ item.quantity }}{{ item.unit }}</template>
                  <template v-if="item.weight > 0">
                    {{ item.quantity > 0 ? " · " : "" }}{{ item.weight }}{{ item.unit }}
                  </template>
                </div>
              </div>
              <div class="text-sm font-semibold tabular-nums">{{ formatMoney(item.lineAmount) }}</div>
            </li>
          </ol>
        </section>

        <!-- 近 7 日趋势 -->
        <section class="flex flex-col rounded-xl border bg-card p-5">
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-sm font-semibold">近 7 日销售趋势</h2>
            <span class="text-xs text-muted-foreground">原始销售额 · 不含售后调整</span>
          </div>
          <p v-if="trend.length === 0" class="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            暂无销售数据
          </p>
          <div v-else class="flex flex-1 items-end gap-2 pt-4">
            <div v-for="point in trend" :key="point.label" class="flex min-w-0 flex-1 flex-col items-center gap-1.5">
              <span class="text-[11px] tabular-nums text-muted-foreground">
                {{ point.totalAmount > 0 ? Math.round(point.totalAmount) : "" }}
              </span>
              <div class="flex h-32 w-full items-end">
                <div
                  class="w-full rounded-t-md bg-primary/70 transition-all"
                  :style="{ height: `${Math.max(4, (point.totalAmount / trendMax) * 100)}%` }"
                  :title="`${point.label} ${formatMoney(point.totalAmount)}`"
                />
              </div>
              <span class="text-[11px] text-muted-foreground">{{ point.label.slice(5) }}</span>
            </div>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>
