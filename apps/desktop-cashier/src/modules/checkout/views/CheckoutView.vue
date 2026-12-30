<script setup lang="ts">
/**
 * 收款页：会话账单（订单聚合、未收款高亮、已退/减免与净收）→ 逐单收款（方式/实收/找零/小票）→
 * 全清后「结账」（settle）→「清台」（close）。
 * 收银台现场售后：已收款单可行级退菜退款 / 整单退款（记售后 + 回补库存 + 退款单）；
 * 未收款单可在本页直接行级退菜（划菜）或去点单页处理；结账后顾客加菜可「继续加菜（重新开台）」。
 * 未收款单可打印预结单（对账单，前台小票机，不收款不开钱箱）。
 * 收款/结账/清台/售后/预结单权限门槛：pos:cashier:write（与后端 requirePermission 同源）。
 */
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { ChevronLeft, RefreshCw } from "lucide-vue-next";
import {
  FUND_ALERT_THRESHOLDS,
  ORDER_ADJUSTMENT_TYPE_LABELS,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  POS_ACCESS_PERMISSION,
  TABLE_SESSION_STATUS_LABELS,
  orderAdjustmentTotal,
  orderItemEffectiveAmount,
  orderItemEffectiveQuantity,
  orderNetAmount,
  type Order,
  type OrderItem,
} from "@restaurant/shared";
import { formatMoney, roundMoney, summarizeOrders } from "@/shared/utils/money";
import { formatDateTime, formatTime } from "@/shared/utils/date";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { usePosStore } from "@/stores/pos.store";
import { tableSessionApi } from "@/modules/session/api/session.api";
import { orderAdjustmentApi } from "@/modules/order/api/adjustment.api";
import { orderApi } from "@/modules/order/api/order.api";
import ItemOpDialog from "@/modules/order/components/ItemOpDialog.vue";
import FundAdjustDialog from "@/modules/order/components/FundAdjustDialog.vue";
import WeightEntryDialog from "@/modules/order/components/WeightEntryDialog.vue";
import { returnableQuantity, useOrderItemOps } from "@/modules/order/order-item-ops";
import { isPendingWeightItem, orderHasPendingWeight, useOrderWeightEntry } from "@/modules/order/order-weight";
import PayDialog from "../components/PayDialog.vue";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import ErrorState from "@/shared/feedback/ErrorState.vue";

const route = useRoute();
const router = useRouter();
const queryClient = useQueryClient();
const authStore = useAuthStore();
const posStore = usePosStore();
const sessionId = computed(() => String(route.params.id ?? ""));
/** 收银线（本页路由已限店长/经理）：可对已收款订单售后退菜/整单退款 */
const canAdjust = computed(() => authStore.hasPermission(POS_ACCESS_PERMISSION.cashier));

/** 未收款订单打印预结单（对账单）：打前台小票机，不收款、不开钱箱；可重复打印 */
const precheckPrintingId = ref<string | null>(null);
async function printPrecheck(order: Order): Promise<void> {
  if (precheckPrintingId.value) return;
  precheckPrintingId.value = order.id;
  try {
    await orderApi.precheckPrint(order.id);
    toast.success("预结单已发送到前台小票机");
  } catch {
    // 请求层已统一提示（门店关闭预结单/未配置前台机/非待收款单等）
  } finally {
    precheckPrintingId.value = null;
  }
}

/** 退菜/退款交互（与点单页共用同一套逻辑与后端口径） */
const {
  opOpen,
  opMode,
  opOrder,
  opItem,
  opReturnable,
  opSubmitting,
  askVoid,
  askReturn,
  confirmOp,
  refundOpen,
  refundTarget,
  refundSubmitting,
  askRefund,
  askComp,
  compMode,
  confirmFund,
} = useOrderItemOps(sessionId);

/** 称重菜录入金额（未收款、未上菜的称重行） */
const {
  weightOpen,
  weightItem,
  weightSubmitting,
  askWeight,
  confirmWeight,
} = useOrderWeightEntry(sessionId);

/** 结账后加菜：SETTLED → OPEN 后回到点单页继续点菜，加完重新收款结账 */
const reopening = ref(false);
async function reopenForAdd() {
  const current = session.value;
  if (!current || reopening.value) return;
  reopening.value = true;
  try {
    await tableSessionApi.reopen(current.id);
    toast.success("已重新开台，可继续加菜；加完请重新收款结账");
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
      queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    ]);
    await router.push({ name: "session-order", params: { id: current.id } });
  } catch {
    // 请求层已提示
  } finally {
    reopening.value = false;
  }
}

function isFullyVoided(item: OrderItem): boolean {
  return orderItemEffectiveQuantity(item) <= 0;
}
function paidStatus(order: Order): boolean {
  return order.status === "PAID" || order.status === "PREPARING" || order.status === "COMPLETED";
}

const sessionQuery = useQuery({
  queryKey: computed(() => ["table-session", sessionId.value]),
  queryFn: () => tableSessionApi.detail(sessionId.value),
  enabled: computed(() => Boolean(sessionId.value)),
  refetchInterval: 10_000,
});
const session = computed(() => sessionQuery.data.value ?? null);
const pageTitle = computed(() => {
  const status = session.value?.status;
  if (status === "OPEN") return "收款";
  if (status === "SETTLED") return "结账 / 清台";
  return "账单";
});

/** 当班资金预警/商品等一律以会话所属门店为准（与点单页 storeId 口径一致），本机记忆门店仅作兜底 */
const storeId = computed(() => session.value?.storeId ?? posStore.storeId);

const orders = computed<Order[]>(() =>
  [...(session.value?.orders ?? [])].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  ),
);

/** 账单聚合：与服务端聚合口径一致（前端聚合仅用于展示一致性校验） */
const bill = computed(() => {
  if (!session.value) {
    return { orderCount: 0, totalAmount: 0, paidAmount: 0, unpaidAmount: 0, unpaidCount: 0 };
  }
  return {
    orderCount: session.value.orderCount,
    totalAmount: session.value.totalAmount,
    paidAmount: session.value.paidAmount,
    unpaidAmount: session.value.unpaidAmount,
    unpaidCount: session.value.unpaidCount,
  };
});
const localBill = computed(() => summarizeOrders(orders.value));
/** 已收款订单的售后累计（退款 + 退菜 + 折扣）：账单净收 = 已收合计 - 售后累计 */
const adjustmentTotal = computed(() =>
  roundMoney(orders.value.reduce((sum, order) => sum + orderAdjustmentTotal(order.adjustments), 0)),
);
const netPaid = computed(() => roundMoney(bill.value.paidAmount - adjustmentTotal.value));

// ---------- 当班资金预警：本店当日退款/折扣/免单累计，超阈值高亮 ----------
const dailySummaryQuery = useQuery({
  queryKey: computed(() => ["daily-adjustment-summary", storeId.value]),
  queryFn: () => orderAdjustmentApi.dailySummary(storeId.value),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 30_000,
});
const dailySummary = computed(() => dailySummaryQuery.data.value ?? null);
// 本单售后提交后 orders 会刷新（新 adjustment），同步拉取当班汇总，预警不等下一个 30 秒轮询
watch(
  () => orders.value.reduce((sum, o) => sum + (o.adjustments?.length ?? 0), 0),
  () => {
    void queryClient.invalidateQueries({ queryKey: ["daily-adjustment-summary"] });
  },
);

type FundAlertLevel = "danger" | "warn" | null;
const fundAlert = computed<FundAlertLevel>(() => {
  const s = dailySummary.value;
  if (!s) return null;
  if (s.totalAmount >= FUND_ALERT_THRESHOLDS.dangerAmount) return "danger";
  if (
    s.totalAmount >= FUND_ALERT_THRESHOLDS.warnAmount ||
    s.compCount > 0 ||
    s.refundCount >= FUND_ALERT_THRESHOLDS.refundCount
  ) {
    return "warn";
  }
  return null;
});
const fundAlertText = computed(() => {
  const s = dailySummary.value;
  if (!s) return "";
  const parts: string[] = [];
  if (s.totalAmount > 0) parts.push(`当日售后累计 ${formatMoney(s.totalAmount)}`);
  if (s.compCount > 0) parts.push(`免单 ${s.compCount} 笔`);
  if (s.refundCount >= FUND_ALERT_THRESHOLDS.refundCount) parts.push(`退款/退菜 ${s.refundCount} 笔`);
  return parts.join("，");
});

const payOpen = ref(false);
const payTarget = ref<Order | null>(null);

function openPay(order: Order) {
  if (orderHasPendingWeight(order)) {
    toast.warning("订单含待录入称重的称重菜，请先录入称重金额再收款");
    return;
  }
  payTarget.value = order;
  payOpen.value = true;
}

async function onPaid() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
    queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
  ]);
}

// ---------- 结账 / 清台 ----------
const settleOpen = ref(false);
const closeOpen = ref(false);
const settling = ref(false);
const closing = ref(false);

const hasPendingWeight = computed(() => orders.value.some(orderHasPendingWeight));
const canSettle = computed(
  () => session.value?.status === "OPEN" && bill.value.unpaidCount === 0 && !hasPendingWeight.value,
);
const settleHint = computed(() => {
  if (!session.value) return "";
  if (session.value.status === "SETTLED") return "已结账，等待清台";
  if (session.value.status === "CLOSED") return "会话已清台";
  if (session.value.status === "ABANDONED") return "会话已放弃";
  if (hasPendingWeight.value) return "有称重菜尚未录入金额，请先录入后再收款/结账";
  if (bill.value.unpaidCount > 0) return `还有 ${bill.value.unpaidCount} 张未收款订单`;
  if (bill.value.orderCount === 0) return "会话内没有有效订单，可直接结账清台";
  return "全部订单已收款，可以结账";
});

async function confirmSettle() {
  if (!session.value || settling.value) return;
  settling.value = true;
  try {
    await tableSessionApi.settle(session.value.id);
    toast.success("已结账，等待清台；确认顾客离席后清台即可释放桌台");
    settleOpen.value = false;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
      queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    ]);
  } catch {
    // 请求层统一提示（存在未收款订单 400 等）
  } finally {
    settling.value = false;
  }
}

async function confirmClose() {
  if (!session.value || closing.value) return;
  closing.value = true;
  try {
    await tableSessionApi.close(session.value.id);
    toast.success("已清台，桌台已释放，可为下一桌开台");
    closeOpen.value = false;
    await queryClient.invalidateQueries({ queryKey: ["table-sessions"] });
    await router.replace({ name: "tables" });
  } catch {
    // 请求层统一提示
  } finally {
    closing.value = false;
  }
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between border-b bg-card px-4 py-3">
      <div class="flex items-center gap-3">
        <button class="flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted" @click="router.push({ name: 'tables' })">
          <ChevronLeft class="size-4" />
          桌台
        </button>
        <template v-if="session">
          <div>
            <div class="flex items-center gap-2">
              <span class="text-lg font-semibold">{{ session.tableName }} · {{ pageTitle }}</span>
              <span class="rounded bg-muted px-2 py-0.5 text-xs font-medium">
                {{ TABLE_SESSION_STATUS_LABELS[session.status] }}
              </span>
            </div>
            <div class="text-xs text-muted-foreground">
              {{ session.partySize }} 人 · 开台 {{ formatDateTime(session.openedAt) }}
            </div>
          </div>
        </template>
      </div>
      <div class="flex items-center gap-2">
        <button class="rounded-md border p-2 hover:bg-muted" title="刷新" @click="sessionQuery.refetch()">
          <RefreshCw class="size-4" />
        </button>
        <button
          v-if="session?.status === 'OPEN'"
          class="rounded-md border px-3 py-2 text-sm hover:bg-muted"
          @click="router.push({ name: 'session-order', params: { id: session.id } })"
        >
          返回点单
        </button>
        <button
          v-if="session?.status === 'SETTLED'"
          class="rounded-md border border-amber-500 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
          :disabled="reopening"
          title="顾客结账后临时加菜：重新开台（留痕），加完需重新收款结账"
          @click="reopenForAdd"
        >
          {{ reopening ? "重新开台中…" : "继续加菜（重新开台）" }}
        </button>
      </div>
    </header>

    <ErrorState v-if="sessionQuery.isError.value" message="会话加载失败" @retry="sessionQuery.refetch()" />

    <div v-else class="flex min-h-0 flex-1">
      <!-- 左：订单列表 -->
      <section class="flex min-w-0 flex-1 flex-col">
        <div class="min-h-0 flex-1 overflow-y-auto p-4">
          <p v-if="orders.length === 0" class="py-16 text-center text-sm text-muted-foreground">
            本会话暂无订单
          </p>
          <div v-else class="space-y-3">
            <article
              v-for="order in orders"
              :key="order.id"
              class="rounded-xl border bg-card p-4 shadow-xs"
              :class="order.status === 'CREATED' ? 'border-amber-300 bg-amber-50/40' : ''"
            >
              <div class="flex items-start justify-between gap-3">
                <div>
                  <div class="flex items-center gap-2">
                    <span class="font-semibold">{{ order.orderNo }}</span>
                    <span
                      class="rounded px-2 py-0.5 text-xs font-medium"
                      :class="
                        order.status === 'CREATED'
                          ? 'bg-amber-100 text-amber-800'
                          : order.status === 'CANCELLED'
                            ? 'bg-muted text-muted-foreground'
                            : 'bg-emerald-100 text-emerald-700'
                      "
                    >
                      {{ ORDER_STATUS_LABELS[order.status] }}
                    </span>
                    <span
                      v-if="order.source && order.source !== 'STAFF'"
                      class="rounded bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800"
                    >
                      {{ ORDER_SOURCE_LABELS[order.source] }}
                    </span>
                    <span class="text-xs text-muted-foreground">{{ formatTime(order.createdAt) }}</span>
                  </div>
                  <ul class="mt-2 space-y-1.5 text-sm">
                    <li v-for="item in order.items ?? []" :key="item.id" class="flex items-start justify-between gap-3 text-xs">
                      <div class="min-w-0 flex-1">
                        <span :class="isFullyVoided(item) ? 'text-muted-foreground line-through' : 'text-muted-foreground'">
                          {{ item.goodsName }}
                          <template v-if="item.skuName"> / {{ item.skuName }}</template>
                          <template v-if="item.modifiersSnapshot.length > 0">
                            / {{ item.modifiersSnapshot.map((m) => m.optionName).join("、") }}
                          </template>
                          ×
                          <template v-if="item.pricingType === 'WEIGHTED'">
                            {{ isPendingWeightItem(item) && !isFullyVoided(item) ? '待称重' : `${item.weight}${item.unit}` }}
                          </template>
                          <template v-else>{{ orderItemEffectiveQuantity(item) }}{{ item.unit }}</template>
                        </span>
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
                          v-if="item.servedAt"
                          class="ml-1 rounded bg-emerald-100 px-1 py-0.5 text-[10px] text-emerald-700"
                        >
                          已上菜
                        </span>
                        <span v-if="item.remark" class="ml-1 text-[11px] text-amber-700">备注：{{ item.remark }}</span>
                        <div v-if="item.voidReason" class="text-[11px] text-amber-700">退菜原因：{{ item.voidReason }}</div>
                      </div>
                      <div class="flex shrink-0 items-center gap-2">
                        <button
                          v-if="
                            order.status === 'CREATED' &&
                            !item.servedAt &&
                            !isFullyVoided(item) &&
                            isPendingWeightItem(item)
                          "
                          class="text-[11px] font-medium text-primary hover:underline"
                          @click="askWeight(order, item)"
                        >
                          录入称重金额
                        </button>
                        <button
                          v-if="order.status === 'CREATED' && !item.servedAt && !isFullyVoided(item)"
                          class="text-[11px] text-destructive hover:underline"
                          @click="askVoid(order, item)"
                        >
                          退菜
                        </button>
                        <button
                          v-else-if="canAdjust && paidStatus(order) && returnableQuantity(order, item) > 0"
                          class="text-[11px] text-destructive hover:underline"
                          @click="askReturn(order, item)"
                        >
                          退菜退款
                        </button>
                        <span
                          class="w-16 text-right tabular-nums"
                          :class="
                            isFullyVoided(item)
                              ? 'text-muted-foreground line-through'
                              : isPendingWeightItem(item)
                                ? 'text-amber-700'
                                : ''
                          "
                        >
                          {{
                            isPendingWeightItem(item) && !isFullyVoided(item)
                              ? "待称重"
                              : formatMoney(orderItemEffectiveAmount(item))
                          }}
                        </span>
                      </div>
                    </li>
                  </ul>

                  <!-- 售后明细：退款/退菜/折扣逐条展示（谁、为什么、多少） -->
                  <div v-if="(order.adjustments?.length ?? 0) > 0" class="mt-2 space-y-1 border-t border-dashed pt-1.5">
                    <div
                      v-for="adj in order.adjustments"
                      :key="adj.id"
                      class="flex items-start justify-between gap-2 text-[11px] text-muted-foreground"
                    >
                      <span class="min-w-0 flex-1">
                        <span class="rounded bg-muted px-1 py-0.5 text-foreground">{{ ORDER_ADJUSTMENT_TYPE_LABELS[adj.type] }}</span>
                        {{ adj.reason }} · {{ adj.operatorName }}
                        <template v-if="adj.approverName"> · 复核 {{ adj.approverName }}</template>
                        <template v-if="adj.type === 'RETURN_ITEM' && adj.items && adj.items.length > 0">
                          （{{ adj.items.map((l) => `${l.goodsName}×${l.quantity}`).join("、") }}）
                        </template>
                      </span>
                      <span class="shrink-0 text-destructive tabular-nums">-{{ formatMoney(adj.amount) }}</span>
                    </div>
                  </div>
                </div>
                <div class="shrink-0 text-right">
                  <div class="text-xl font-semibold tabular-nums" :class="order.status === 'CANCELLED' ? 'text-muted-foreground line-through' : ''">
                    {{ formatMoney(order.status === "CANCELLED" ? order.totalAmount : orderNetAmount(order)) }}
                  </div>
                  <div v-if="orderAdjustmentTotal(order.adjustments) > 0" class="text-[11px] text-muted-foreground">
                    原 {{ formatMoney(order.totalAmount) }} · 已退/减 {{ formatMoney(orderAdjustmentTotal(order.adjustments)) }}
                  </div>
                  <div v-if="order.status === 'CREATED'" class="mt-2 flex flex-col items-end gap-1.5">
                    <button
                      class="h-10 rounded-lg bg-primary px-6 text-sm font-medium text-primary-foreground disabled:opacity-50"
                      :disabled="orderHasPendingWeight(order)"
                      :title="orderHasPendingWeight(order) ? '请先录入称重金额再收款' : ''"
                      @click="openPay(order)"
                    >
                      {{ orderHasPendingWeight(order) ? "待录入称重" : "收款" }}
                    </button>
                    <button
                      v-if="canAdjust"
                      class="h-8 rounded-lg border px-3 text-xs hover:bg-muted disabled:opacity-50"
                      :disabled="precheckPrintingId === order.id"
                      title="打印未收款订单对账单（明细 + 应收合计），不收款、不打开钱箱"
                      @click="printPrecheck(order)"
                    >
                      {{ precheckPrintingId === order.id ? "打印中…" : "打印预结单" }}
                    </button>
                  </div>
                  <template v-else-if="order.status !== 'CANCELLED'">
                    <div class="mt-2 text-xs text-muted-foreground">
                      {{ order.paymentMethod ? PAYMENT_METHOD_LABELS[order.paymentMethod] : "已收款" }}
                      <template v-if="order.paidByName"> · {{ order.paidByName }}</template>
                      <template v-if="order.changeAmount"> · 找零 {{ formatMoney(order.changeAmount) }}</template>
                    </div>
                    <div v-if="canAdjust && orderNetAmount(order) > 0" class="mt-1 flex justify-end gap-3">
                      <button
                        class="text-xs text-muted-foreground hover:text-destructive hover:underline"
                        @click="askRefund(order)"
                      >
                        整单退款
                      </button>
                      <button
                        class="text-xs text-muted-foreground hover:text-destructive hover:underline"
                        @click="askComp(order)"
                      >
                        免单
                      </button>
                    </div>
                  </template>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      <!-- 右：会话总账 -->
      <aside class="flex w-[360px] shrink-0 flex-col border-l bg-card">
        <div class="border-b px-5 py-4">
          <h2 class="text-base font-semibold">会话总账</h2>
          <p class="text-xs text-muted-foreground">逐单收款，审计 1:1</p>
        </div>
        <div class="flex-1 space-y-4 p-5">
          <div class="space-y-2 text-sm">
            <div class="flex justify-between">
              <span class="text-muted-foreground">有效订单</span>
              <span class="font-medium tabular-nums">{{ bill.orderCount }} 单</span>
            </div>
            <div class="flex justify-between">
              <span class="text-muted-foreground">应收合计</span>
              <span class="font-medium tabular-nums">{{ formatMoney(bill.totalAmount) }}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-muted-foreground">已收合计</span>
              <span class="font-medium tabular-nums text-emerald-600">{{ formatMoney(bill.paidAmount) }}</span>
            </div>
            <div v-if="adjustmentTotal > 0" class="flex justify-between">
              <span class="text-muted-foreground">已退 / 减免</span>
              <span class="font-medium tabular-nums text-destructive">-{{ formatMoney(adjustmentTotal) }}</span>
            </div>
            <div class="flex justify-between border-t pt-2">
              <span class="text-muted-foreground">净收合计</span>
              <span class="font-medium tabular-nums">{{ formatMoney(netPaid) }}</span>
            </div>
            <div class="flex justify-between border-t pt-2">
              <span class="text-muted-foreground">未收合计</span>
              <span class="text-lg font-semibold tabular-nums" :class="bill.unpaidAmount > 0 ? 'text-destructive' : ''">
                {{ formatMoney(bill.unpaidAmount) }}
              </span>
            </div>
            <div class="flex justify-between text-xs text-muted-foreground">
              <span>未收款订单</span>
              <span>{{ bill.unpaidCount }} 单</span>
            </div>
          </div>

          <div
            v-if="fundAlert"
            class="rounded-md border px-3 py-2 text-xs"
            :class="fundAlert === 'danger' ? 'border-red-200 bg-red-50 text-red-700' : 'border-amber-200 bg-amber-50 text-amber-800'"
          >
            <span class="font-semibold">{{ fundAlert === "danger" ? "资金异常强提醒" : "当班资金提示" }}</span>
            {{ fundAlertText }}。请核对退款/免单凭证与双人复核记录，异常及时上报。
          </div>

          <div
            v-if="localBill.totalAmount !== bill.totalAmount"
            class="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800"
          >
            提示：订单明细合计与服务端聚合不一致，请刷新后重试
          </div>

          <div class="space-y-2 pt-2">
            <template v-if="session?.status === 'OPEN'">
              <button
                class="h-12 w-full rounded-lg bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50"
                :disabled="!canSettle"
                @click="settleOpen = true"
              >
                结账（全部已收）
              </button>
              <p class="text-center text-xs text-muted-foreground">{{ settleHint }}</p>
            </template>

            <template v-else-if="session?.status === 'SETTLED'">
              <div class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900">
                <div class="font-semibold">已结账，等待清台</div>
                <p class="mt-0.5 text-amber-900/80">
                  确认顾客离席并清理桌台后点「清台」，桌台会立即释放为空闲，可供下一桌开台。
                </p>
              </div>
              <button
                class="h-12 w-full rounded-lg bg-primary text-base font-semibold text-primary-foreground hover:bg-primary/90"
                @click="closeOpen = true"
              >
                清台（翻台释放桌台）
              </button>
              <button
                class="h-10 w-full rounded-lg border text-sm font-medium hover:bg-muted disabled:opacity-50"
                :disabled="reopening"
                title="顾客结账后临时加菜：重新开台（留痕），加完需重新收款结账"
                @click="reopenForAdd"
              >
                {{ reopening ? "重新开台中…" : "顾客临时加菜：重新开台" }}
              </button>
            </template>

            <p v-else class="text-center text-xs text-muted-foreground">{{ settleHint }}</p>
          </div>
        </div>
      </aside>
    </div>

    <PayDialog v-model:open="payOpen" :order="payTarget" @paid="onPaid" />
    <ItemOpDialog
      v-model:open="opOpen"
      :mode="opMode"
      :order="opOrder"
      :item="opItem"
      :returnable="opReturnable"
      :submitting="opSubmitting"
      @confirm="confirmOp"
    />
    <FundAdjustDialog
      v-model:open="refundOpen"
      :comp-mode="compMode"
      :order="refundTarget"
      :submitting="refundSubmitting"
      @confirm="confirmFund"
    />
    <WeightEntryDialog
      v-model:open="weightOpen"
      :item="weightItem"
      :submitting="weightSubmitting"
      @confirm="confirmWeight"
    />
    <ConfirmDialog
      v-model:open="settleOpen"
      title="结账确认"
      :description="`确认对 ${session?.tableName ?? ''} 结账？结账后会话进入待清台；如顾客临时加菜，可在待清台状态点「继续加菜（重新开台）」，加完需重新收款结账。`"
      confirm-text="确认结账"
      :loading="settling"
      @confirm="confirmSettle"
    />
    <ConfirmDialog
      v-model:open="closeOpen"
      title="清台确认"
      :description="`确认 ${session?.tableName ?? ''} 已清理完毕？清台后桌台释放为空闲。`"
      confirm-text="确认清台"
      :loading="closing"
      @confirm="confirmClose"
    />
  </div>
</template>
