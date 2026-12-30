<script setup lang="ts">
/**
 * 总部工作台补充块（超管 / 财务共用）：经营环比 + 今日门店排行 + 待办中心。
 *
 * - 环比：今日营业额/订单数 对比昨日，近 30 天营业额 对比前 30 天（上一等长周期，两次请求、端上算差值）；
 *   上期无基期（≤ 0）显示「—」。口径见 hq-math.ts（与移动端总部数据 Tab 对齐）。
 * - 门店排行：取今日销售报表的 byStore，按净销售额降序、占比分母为全部门店合计净额；单店账号不展示。
 * - 待办中心：采购待核对 / 盘点待核对 / 打印结果未知待确认 / 打印失败待补打 / 今日日结未锁定门店，按数据范围聚合计数；
 *   无目标页权限的项不请求、不展示（useCanVisit 与菜单/守卫同源）；空白即「暂无待处理」。
 *   日结项口径与日结单页的「今日进度」一致：数据范围内门店数 − 今日已锁定日结的门店数（日结行只在首次锁定时创建，
 *   所以「没行」= 未锁定；今日未营业的门店也计入，仅作催办提示）。
 */
import { computed, onMounted, onUnmounted, watch } from "vue";
import { useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@restaurant/ui";
import {
  beijingBizDate,
  SETTLEMENT_STATUS,
  type PurchaseCreatedEventPayload,
  type SalesReport,
  type SettlementLockChangedEventPayload,
} from "@restaurant/shared";
import {
  connectSocket,
  onPurchaseCreated,
  onSettlementLockChanged,
  subscribeStores,
} from "@/api/socket";
import { lastNDaysISO, todayISO } from "@/shared/utils/date";
import { useCanVisit } from "@/router/useCanVisit";
import { reportApi } from "@/modules/report/api/report.api";
import { stockApi } from "@/modules/stock/api/stock.api";
import { printApi } from "@/modules/print/api/print.api";
import { settlementApi } from "@/modules/settlement/api/settlement.api";
import { useStoreContext } from "@/modules/store/store-context";
import {
  deltaPct,
  deltaTone,
  formatDeltaPct,
  formatShare,
  previousRange,
  storeRanking,
} from "../hq-math";

const props = defineProps<{
  todayReport?: SalesReport | null;
  trendReport?: SalesReport | null;
}>();

const router = useRouter();
const queryClient = useQueryClient();
const canVisit = useCanVisit();
const today = todayISO();
const last30 = lastNDaysISO(30);
const prevDayRange = computed(() => previousRange(today, today));
const prev30Range = computed(() => previousRange(last30, today));

const money = (n: number) => `¥${n.toFixed(2)}`;
const num = (n: number) => n.toLocaleString("zh-CN");

// ---------- 环比：上一等长周期两次请求 ----------
const { data: prevDay, isPending: prevDayPending } = useQuery({
  queryKey: ["hq-insights-prev-day", today],
  queryFn: () =>
    reportApi.sales({
      startDate: prevDayRange.value!.startDate,
      endDate: prevDayRange.value!.endDate,
      granularity: "DAY",
    }),
  enabled: computed(() => Boolean(prevDayRange.value)),
  staleTime: 60_000,
});
const { data: prev30, isPending: prev30Pending } = useQuery({
  queryKey: ["hq-insights-prev-30", last30],
  queryFn: () =>
    reportApi.sales({
      startDate: prev30Range.value!.startDate,
      endDate: prev30Range.value!.endDate,
      granularity: "DAY",
    }),
  enabled: computed(() => Boolean(prev30Range.value)),
  staleTime: 60_000,
});

const deltas = computed(() => {
  const cur = props.todayReport?.summary;
  const y = prevDay.value?.summary;
  const cur30 = props.trendReport?.summary;
  const p30 = prev30.value?.summary;
  const rows = [
    {
      key: "today-amount",
      label: "今日营业额 · 较昨日",
      value: cur && y ? deltaPct(cur.totalAmount, y.totalAmount) : null,
      base: y ? `昨日 ${money(y.totalAmount)}` : prevDayPending.value ? "加载中…" : "—",
    },
    {
      key: "today-orders",
      label: "今日订单数 · 较昨日",
      value: cur && y ? deltaPct(cur.orderCount, y.orderCount) : null,
      base: y ? `昨日 ${num(y.orderCount)} 单` : prevDayPending.value ? "加载中…" : "—",
    },
    {
      key: "30d-amount",
      label: "近 30 天营业额 · 较前 30 天",
      value: cur30 && p30 ? deltaPct(cur30.totalAmount, p30.totalAmount) : null,
      base: p30 ? `前 30 天 ${money(p30.totalAmount)}` : prev30Pending.value ? "加载中…" : "—",
    },
  ];
  return rows.map((r) => ({ ...r, tone: deltaTone(r.value) }));
});

const toneClass: Record<string, string> = {
  up: "text-emerald-600",
  down: "text-red-600",
  flat: "text-muted-foreground",
  none: "text-muted-foreground",
};

// ---------- 今日门店排行 / 占比 ----------
const ranking = computed(() => storeRanking(props.todayReport?.byStore ?? []));
const showRanking = computed(() => ranking.value.length > 1);

// ---------- 待办中心：权限内才请求 ----------
const canPurchase = computed(() => canVisit("stock-purchases"));
const canCount = computed(() => canVisit("stock-inventory-counts"));
const canPrint = computed(() => canVisit("print-tasks"));
const canSettlement = computed(() => canVisit("finance-settlements"));
const canRisk = computed(
  () => canVisit("finance-settlements") || canVisit("orders") || canVisit("finance-adjustments"),
);
const { storeList } = useStoreContext();
const todayBiz = beijingBizDate();

const purchaseTodo = useQuery({
  queryKey: ["hq-todo-purchases"],
  queryFn: () => stockApi.purchases({ status: "DRAFT", page: 1, pageSize: 1 }),
  enabled: canPurchase,
  refetchInterval: 60_000,
});
const countTodo = useQuery({
  queryKey: ["hq-todo-inventory-counts"],
  queryFn: () => stockApi.counts({ status: "PENDING", page: 1, pageSize: 1 }),
  enabled: canCount,
  refetchInterval: 60_000,
});
const printUnknownTodo = useQuery({
  queryKey: ["hq-todo-print-unknown"],
  queryFn: () => printApi.tasks({ status: "UNKNOWN", page: 1, pageSize: 1 }),
  enabled: canPrint,
  refetchInterval: 60_000,
});
const printFailedTodo = useQuery({
  queryKey: ["hq-todo-print-failed"],
  queryFn: () => printApi.tasks({ status: "FAILED", page: 1, pageSize: 1 }),
  enabled: canPrint,
  refetchInterval: 60_000,
});

const settlementLockedTodo = useQuery({
  queryKey: ["hq-todo-settlement-locked", todayBiz],
  queryFn: () =>
    settlementApi.list({
      page: 1,
      pageSize: 100,
      from: todayBiz,
      to: todayBiz,
      status: SETTLEMENT_STATUS.LOCKED,
    }),
  enabled: canSettlement,
  refetchInterval: 60_000,
});
/** 近 7 日风控提醒：反结次数 + 退菜/售后金额（只提醒，有数据才显示） */
const riskTodo = useQuery({
  queryKey: ["hq-todo-risk-summary"],
  queryFn: () => reportApi.hqRiskSummary({ days: 7 }),
  enabled: canRisk,
  refetchInterval: 60_000,
});
const risk = computed(() => riskTodo.data.value ?? null);
const compactRiskMoney = (n: number) => (n >= 10000 ? `¥${(n / 10000).toFixed(1)}万` : `¥${n.toFixed(0)}`);

/** 今日未锁定日结的门店数：数据范围内门店数 − 今日已锁定门店数（与日结单页今日进度同口径） */
const settlementUnlockedCount = computed(() => {
  if (!canSettlement.value) return null;
  const locked = new Set((settlementLockedTodo.data.value?.list ?? []).map((r) => r.storeId));
  const total = storeList.value.length;
  if (total === 0) return null;
  return Math.max(total - locked.size, 0);
});

type TodoRow = {
  key: string;
  label: string;
  desc: string;
  visible: boolean;
  count: number | null;
  pending: boolean;
  name: string;
  status: string;
  display?: string;
  hideWhenZero?: boolean;
};

const todos = computed(() => {
  const rows: TodoRow[] = [
    {
      key: "settlement",
      label: "今日日结 · 未锁定门店",
      desc: "门店还没锁今日日结（今日未营业门店也计入）",
      visible: canSettlement.value,
      count: settlementUnlockedCount.value,
      pending: settlementLockedTodo.isPending.value || storeList.value.length === 0,
      name: "finance-settlements",
      status: "",
    },
    {
      key: "purchase",
      label: "采购入库 · 待核对",
      desc: "门店已建单，等总部核对入库",
      visible: canPurchase.value,
      count: purchaseTodo.data.value?.total ?? null,
      pending: purchaseTodo.isPending.value,
      name: "stock-purchases",
      status: "DRAFT",
    },
    {
      key: "count",
      label: "盘点单 · 待核对",
      desc: "门店已录入实盘，等总部确认调账/驳回",
      visible: canCount.value,
      count: countTodo.data.value?.total ?? null,
      pending: countTodo.isPending.value,
      name: "stock-inventory-counts",
      status: "PENDING",
    },
    {
      key: "print-unknown",
      label: "打印任务 · 结果未知待确认",
      desc: "已发出但没收到出纸回执，需人工核对",
      visible: canPrint.value,
      count: printUnknownTodo.data.value?.total ?? null,
      pending: printUnknownTodo.isPending.value,
      name: "print-tasks",
      status: "UNKNOWN",
    },
    {
      key: "print-failed",
      label: "打印任务 · 失败待补打",
      desc: "重试耗尽或确认未出纸，可补打",
      visible: canPrint.value,
      count: printFailedTodo.data.value?.total ?? null,
      pending: printFailedTodo.isPending.value,
      name: "print-tasks",
      status: "FAILED",
    },
    {
      key: "risk-unlock",
      label: "近 7 日 · 日结反结",
      desc: risk.value
        ? `近 7 天反结 ${risk.value.unlockCount} 次` +
          (risk.value.unlockStores.length
            ? `（${risk.value.unlockStores.map((s) => `${s.storeName} ${s.count} 次`).join("、")}）`
            : "")
        : "近 7 天有门店反结日结，点去看明细",
      visible: canRisk.value,
      count: risk.value?.unlockCount ?? null,
      display: risk.value ? String(risk.value.unlockCount) : undefined,
      pending: riskTodo.isPending.value,
      hideWhenZero: true,
      name: "finance-settlements",
      status: "",
    },
    {
      key: "risk-refund",
      label: "近 7 日 · 退菜 / 售后",
      desc: risk.value
        ? `近 7 天退菜/售后 ${risk.value.refundCount} 笔 · 合计 ¥${risk.value.refundAmount.toFixed(2)}`
        : "近 7 天退菜/售后金额",
      visible: canRisk.value,
      count: risk.value?.refundCount ?? null,
      display: risk.value ? compactRiskMoney(risk.value.refundAmount) : undefined,
      pending: riskTodo.isPending.value,
      hideWhenZero: true,
      name: "orders",
      status: "",
    },
  ];
  return rows.filter((r) => r.visible && !(r.hideWhenZero && !r.pending && (r.count ?? 0) === 0));
});

function openTodo(t: { name: string; status: string }) {
  void router.push({ name: t.name, query: t.status ? { status: t.status } : {} });
}

// ---------- 待办实时刷新：门店建单/日结锁定事件即时失效，60s 轮询仅作断线兜底 ----------
let stopPurchaseCreated: (() => void) | null = null;
let stopLockChanged: (() => void) | null = null;

onMounted(() => {
  connectSocket();
  subscribeStores(storeList.value.map((s) => s.id));
  stopPurchaseCreated = onPurchaseCreated((payload: PurchaseCreatedEventPayload) => {
    void queryClient.invalidateQueries({ queryKey: ["hq-todo-purchases"] });
    toast.info("门店新建采购单", {
      description: `采购单 ${payload.orderNo} 待核对入库`,
    });
  });
  stopLockChanged = onSettlementLockChanged((payload: SettlementLockChangedEventPayload) => {
    if (payload.bizDate !== todayBiz) return;
    void queryClient.invalidateQueries({ queryKey: ["hq-todo-settlement-locked", todayBiz] });
  });
});

watch(
  () => storeList.value.map((s) => s.id).join(","),
  () => subscribeStores(storeList.value.map((s) => s.id)),
);

onUnmounted(() => {
  stopPurchaseCreated?.();
  stopLockChanged?.();
});
</script>

<template>
  <div class="space-y-4">
    <!-- 经营环比 -->
    <Card>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">经营环比</CardTitle>
      </CardHeader>
      <CardContent class="grid gap-3 sm:grid-cols-3">
        <div v-for="d in deltas" :key="d.key" class="rounded-md border px-3 py-2">
          <p class="text-xs text-muted-foreground">{{ d.label }}</p>
          <p class="mt-1 text-lg font-semibold tabular-nums" :class="toneClass[d.tone]">
            {{ formatDeltaPct(d.value) }}
          </p>
          <p class="text-[11px] text-muted-foreground">{{ d.base }}</p>
        </div>
      </CardContent>
    </Card>

    <div class="grid gap-3" :class="showRanking ? 'lg:grid-cols-2' : ''">
      <!-- 今日门店排行 -->
      <Card v-if="showRanking">
        <CardHeader class="pb-2">
          <div class="flex items-center justify-between">
            <CardTitle class="text-sm">
              今日门店排行
              <span class="text-xs font-normal text-muted-foreground">按净销售额 · 占比为全部门店合计</span>
            </CardTitle>
            <button class="text-xs text-primary hover:underline" @click="router.push({ name: 'report-sales' })">
              销售报表 →
            </button>
          </div>
        </CardHeader>
        <CardContent class="space-y-2">
          <div v-for="(row, i) in ranking" :key="row.storeId" class="flex items-center gap-2 text-xs">
            <span class="w-4 text-muted-foreground">{{ i + 1 }}</span>
            <span class="w-28 truncate" :title="row.storeName">{{ row.storeName }}</span>
            <div class="h-1.5 min-w-0 flex-1 overflow-hidden rounded bg-muted">
              <div class="h-1.5 rounded bg-primary" :style="{ width: formatShare(row.share) }" />
            </div>
            <span class="w-12 text-right tabular-nums">{{ formatShare(row.share) }}</span>
            <span class="w-24 text-right tabular-nums">{{ money(row.netAmount) }}</span>
          </div>
          <p class="pt-1 text-[11px] text-muted-foreground">
            净销售额 = 已收款流水 − 退款退菜 − 折扣；订单数合计 {{ num(todayReport?.summary.orderCount ?? 0) }} 单
          </p>
        </CardContent>
      </Card>

      <!-- 待办中心 -->
      <Card v-if="todos.length">
        <CardHeader class="pb-2">
          <CardTitle class="text-sm">待办中心 <span class="text-xs font-normal text-muted-foreground">数据范围内全部门店</span></CardTitle>
        </CardHeader>
        <CardContent class="space-y-2">
          <button
            v-for="t in todos"
            :key="t.key"
            type="button"
            class="flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-xs transition-colors hover:border-primary disabled:cursor-default"
            :disabled="t.count === 0"
            @click="t.count !== 0 && openTodo(t)"
          >
            <span class="min-w-0">
              <span class="block text-sm font-medium">{{ t.label }}</span>
              <span class="block text-muted-foreground">{{ t.desc }}</span>
            </span>
            <span
              class="shrink-0 rounded-full px-2 py-0.5 text-sm font-semibold tabular-nums"
              :class="
                t.pending
                  ? 'text-muted-foreground'
                  : t.count === 0
                    ? 'text-muted-foreground'
                    : 'bg-amber-100 text-amber-800'
              "
            >
              {{ t.pending ? "…" : (t.display ?? (t.count ?? 0)) }}
            </span>
          </button>
        </CardContent>
      </Card>
    </div>
  </div>
</template>