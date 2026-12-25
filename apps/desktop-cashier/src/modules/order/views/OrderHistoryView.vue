<script setup lang="ts">
/**
 * 订单检索与补打（收银台）：
 * 补上「清台后找不回订单、补打够不着」的缺口——桌台页只看在营桌台，已清台会话的订单在这里按时间/单号/桌号/状态检索，
 * 详情看商品快照、金额、支付方式与售后记录，并可直接重打结账单 / 后厨单（未收款单可打预结单）。
 *
 * 口径：
 * - 时间范围按本机自然日换算成时刻传给服务端（createdFrom/createdTo），在服务端分页过滤而不是端上筛首页；
 *   「近 7 天」= 含今天在内的 7 个自然日；
 * - 补打走订单接口 POST /orders/:id/reprint-ticket（收银写权限 POS_CASHIER_WRITE），不依赖打印管理权限；
 *   补打是新打印任务、票面标注「补打」、不开钱箱；同一接口每次调用都再出一张，按需点；
 * - 总部只读账号（超管/财务）沿用 oversightOnly：可检索可看，补打/预结单给原因拦截。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { Eye, Printer, ReceiptText, RefreshCw, Search } from "lucide-vue-next";
import {
  ORDER_ADJUSTMENT_TYPE_LABELS,
  ORDER_DINE_TYPE_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  PAYMENT_METHOD_LABELS,
  orderNetAmount,
  type DineType,
  type Order,
  type OrderStatus,
} from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { formatDateTime } from "@/shared/utils/date";
import {
  usePosAccess,
  POS_CASHIER_DENIED_HINT,
  POS_OVERSIGHT_HINT,
} from "@/modules/auth/pos-access";
import { usePosStore } from "@/stores/pos.store";
import { orderApi } from "../api/order.api";

const queryClient = useQueryClient();
const posStore = usePosStore();
const storeId = computed(() => posStore.storeId);
const { canCashier, oversightOnly } = usePosAccess();

const PAGE_SIZE = 20;

// ---------- 时间范围：今日 / 近 7 天（含今天），按本机自然日换算成时刻 ----------
const range = ref<"today" | "week">("today");
function startOfLocalDay(offsetDays = 0): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return d;
}
const rangeFrom = computed(() => (range.value === "today" ? startOfLocalDay(0) : startOfLocalDay(-6)));
const rangeTo = computed(() => startOfLocalDay(1));

// ---------- 筛选条件 ----------
const dineType = ref<"ALL" | DineType>("ALL");
const statusFilter = ref<"ALL" | OrderStatus>("ALL");
const keywordInput = ref("");
const keyword = ref("");
let keywordTimer: ReturnType<typeof setTimeout> | null = null;
watch(keywordInput, (value) => {
  if (keywordTimer) clearTimeout(keywordTimer);
  keywordTimer = setTimeout(() => {
    keyword.value = value.trim();
  }, 300);
});
onUnmounted(() => {
  if (keywordTimer) clearTimeout(keywordTimer);
});

const page = ref(1);
watch([range, dineType, statusFilter, keyword, storeId], () => {
  page.value = 1;
});

const queryKey = computed(() => [
  "pos-order-history",
  storeId.value,
  range.value,
  dineType.value,
  statusFilter.value,
  keyword.value,
  page.value,
]);

const ordersQuery = useQuery({
  queryKey,
  queryFn: () =>
    orderApi.list({
      storeId: storeId.value,
      page: page.value,
      pageSize: PAGE_SIZE,
      createdFrom: rangeFrom.value.toISOString(),
      createdTo: rangeTo.value.toISOString(),
      ...(dineType.value !== "ALL" ? { dineType: dineType.value } : {}),
      ...(statusFilter.value !== "ALL" ? { status: statusFilter.value } : {}),
      ...(keyword.value ? { keyword: keyword.value } : {}),
    }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 30_000,
});

const orders = computed<Order[]>(() => ordersQuery.data.value?.list ?? []);
const total = computed(() => ordersQuery.data.value?.total ?? 0);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / PAGE_SIZE)));

// ---------- 选中订单 + 详情 ----------
const selectedId = ref<string | null>(null);
watch(orders, (rows) => {
  if (rows.length === 0) {
    selectedId.value = null;
    return;
  }
  if (!rows.some((row) => row.id === selectedId.value)) {
    selectedId.value = rows[0]!.id;
  }
});

const detailQuery = useQuery({
  queryKey: computed(() => ["pos-order-detail", selectedId.value]),
  queryFn: () => orderApi.detail(selectedId.value as string),
  enabled: computed(() => Boolean(selectedId.value)),
});
const detail = computed<Order | null>(() => detailQuery.data.value ?? null);
const detailItems = computed(() => detail.value?.items ?? []);
const detailAdjustments = computed(() => detail.value?.adjustments ?? []);

const STATUS_CLASS: Record<OrderStatus, string> = {
  CREATED: "bg-amber-50 text-amber-700",
  PAID: "bg-sky-50 text-sky-700",
  PREPARING: "bg-indigo-50 text-indigo-700",
  COMPLETED: "bg-emerald-50 text-emerald-700",
  CANCELLED: "bg-muted text-muted-foreground",
};

/** 桌台/类型展示：外带不挂桌台，堂食带桌号 */
function tableLabel(order: Order): string {
  if (order.dineType === "TAKEOUT") return "外带";
  return order.tableNo ? `${order.tableNo} 桌` : "堂食";
}

// ---------- 补打 / 预结单（收银写权限）----------
const reprintKind = ref<"PRECHECK" | "RECEIPT" | "KITCHEN" | null>(null);

function denyReason(): string {
  return oversightOnly.value ? POS_OVERSIGHT_HINT : POS_CASHIER_DENIED_HINT;
}

async function runReprint(order: Order, kind: "PRECHECK" | "RECEIPT" | "KITCHEN") {
  if (reprintKind.value) return;
  if (oversightOnly.value) {
    toast.info(POS_OVERSIGHT_HINT);
    return;
  }
  if (!canCashier.value) {
    toast.warning(POS_CASHIER_DENIED_HINT);
    return;
  }
  reprintKind.value = kind;
  try {
    if (kind === "PRECHECK") {
      await orderApi.precheckPrint(order.id);
      toast.success("已发起预结单打印，请留意前台小票机");
    } else {
      await orderApi.reprintTicket(order.id, { type: kind });
      toast.success(
        kind === "RECEIPT" ? "已发起补打结账单（票面标注「补打」，不弹钱箱）" : "已发起补打后厨单（票面标注「补打」）",
      );
    }
    // 详情里不带打印任务列表，这里只刷新订单本身（状态可能被别处改变）
    await queryClient.invalidateQueries({ queryKey: ["pos-order-detail", order.id] });
  } catch {
    // 请求层已提示（无可用打印机、已取消等）
  } finally {
    reprintKind.value = null;
  }
}

/** 可重打结账单：已收款（paidAt 非空）且不是已取消 */
function canReprintReceipt(order: Order): boolean {
  return Boolean(order.paidAt) && order.status !== "CANCELLED" && order.status !== "CREATED";
}
/** 可重打后厨单：未取消单都可（未收款单也可能已经出过后厨单） */
function canReprintKitchen(order: Order): boolean {
  return order.status !== "CANCELLED";
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between gap-3 border-b bg-card px-4 py-2.5">
      <div class="min-w-0">
        <h1 class="text-lg font-semibold">订单</h1>
        <p class="text-xs text-muted-foreground">
          本店订单检索（含已清台桌的订单）：按时间 / 类型 / 状态 / 单号桌号查找，详情里看明细、支付与售后，可补打结账单 / 后厨单
        </p>
      </div>
      <button
        class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        @click="ordersQuery.refetch()"
      >
        <RefreshCw class="size-4" />
        刷新
      </button>
    </header>

    <div
      v-if="oversightOnly"
      class="flex shrink-0 items-start gap-2 border-b border-sky-300/70 bg-sky-50 px-4 py-2 text-xs leading-relaxed text-sky-900"
    >
      <Eye class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ POS_OVERSIGHT_HINT }}</span>
    </div>

    <!-- 筛选条 -->
    <div class="flex shrink-0 flex-wrap items-center gap-2 border-b bg-card px-4 py-2.5">
      <div class="flex overflow-hidden rounded-lg border">
        <button
          class="px-3 py-1.5 text-sm"
          :class="range === 'today' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'"
          @click="range = 'today'"
        >
          今日
        </button>
        <button
          class="border-l px-3 py-1.5 text-sm"
          :class="range === 'week' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'"
          @click="range = 'week'"
        >
          近 7 天
        </button>
      </div>
      <select
        v-model="dineType"
        class="h-9 rounded-lg border bg-card px-2 text-sm outline-none focus-visible:border-ring"
      >
        <option value="ALL">全部类型</option>
        <option value="DINE_IN">堂食</option>
        <option value="TAKEOUT">外带</option>
      </select>
      <select
        v-model="statusFilter"
        class="h-9 rounded-lg border bg-card px-2 text-sm outline-none focus-visible:border-ring"
      >
        <option value="ALL">全部状态</option>
        <option v-for="s in ORDER_STATUSES" :key="s" :value="s">{{ ORDER_STATUS_LABELS[s] }}</option>
      </select>
      <div class="relative min-w-[200px] flex-1">
        <Search class="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          v-model="keywordInput"
          type="text"
          placeholder="输入单号或桌号搜索"
          class="h-9 w-full rounded-lg border pl-9 pr-3 text-sm outline-none focus-visible:border-ring"
        />
      </div>
    </div>

    <div class="flex min-h-0 flex-1">
      <!-- 左侧：订单列表 -->
      <section class="flex min-w-0 flex-1 flex-col">
        <div class="grid shrink-0 grid-cols-[1.4fr_1fr_0.8fr_0.9fr_1.2fr] gap-2 border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
          <span>单号</span>
          <span>桌台 / 类型</span>
          <span>状态</span>
          <span class="text-right">金额</span>
          <span class="text-right">下单时间</span>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto">
          <p v-if="ordersQuery.isPending.value" class="py-16 text-center text-sm text-muted-foreground">加载订单…</p>
          <p v-else-if="ordersQuery.isError.value" class="py-16 text-center text-sm text-destructive">
            订单加载失败，请点右上角刷新重试
          </p>
          <p v-else-if="orders.length === 0" class="py-16 text-center text-sm text-muted-foreground">
            {{ range === "today" ? "今天" : "近 7 天" }}没有符合条件的订单
          </p>
          <button
            v-for="order in orders"
            :key="order.id"
            class="grid w-full grid-cols-[1.4fr_1fr_0.8fr_0.9fr_1.2fr] items-center gap-2 border-b px-4 py-2.5 text-left text-sm transition-colors hover:bg-muted/50"
            :class="selectedId === order.id ? 'bg-primary/5' : ''"
            @click="selectedId = order.id"
          >
            <span class="truncate font-medium">{{ order.orderNo }}</span>
            <span class="truncate text-muted-foreground">{{ tableLabel(order) }}</span>
            <span>
              <span class="rounded px-1.5 py-0.5 text-[11px]" :class="STATUS_CLASS[order.status]">
                {{ ORDER_STATUS_LABELS[order.status] }}
              </span>
            </span>
            <span class="text-right font-medium tabular-nums">{{ formatMoney(order.totalAmount) }}</span>
            <span class="text-right text-xs text-muted-foreground">{{ formatDateTime(order.createdAt) }}</span>
          </button>
        </div>
        <div class="flex shrink-0 items-center justify-between border-t bg-card px-4 py-2 text-xs text-muted-foreground">
          <span>共 {{ total }} 单 · 第 {{ page }} / {{ totalPages }} 页</span>
          <div class="flex items-center gap-2">
            <button
              class="rounded-md border px-3 py-1 hover:bg-muted disabled:opacity-40"
              :disabled="page <= 1"
              @click="page -= 1"
            >
              上一页
            </button>
            <button
              class="rounded-md border px-3 py-1 hover:bg-muted disabled:opacity-40"
              :disabled="page >= totalPages"
              @click="page += 1"
            >
              下一页
            </button>
          </div>
        </div>
      </section>

      <!-- 右侧：订单详情 -->
      <aside class="flex w-[440px] shrink-0 flex-col overflow-y-auto border-l bg-card p-4">
        <div v-if="!selectedId" class="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
          <ReceiptText class="size-8 opacity-40" />
          <p class="text-sm">点击左侧订单查看明细</p>
        </div>
        <template v-else>
          <p v-if="detailQuery.isPending.value" class="py-16 text-center text-sm text-muted-foreground">加载订单详情…</p>
          <p v-else-if="detailQuery.isError.value" class="py-16 text-center text-sm text-destructive">订单详情加载失败</p>
          <template v-else-if="detail">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-base font-semibold">{{ detail.orderNo }}</div>
                <div class="mt-0.5 text-xs text-muted-foreground">
                  {{ tableLabel(detail) }} · {{ ORDER_DINE_TYPE_LABELS[detail.dineType] }}
                </div>
              </div>
              <span class="shrink-0 rounded px-2 py-0.5 text-xs" :class="STATUS_CLASS[detail.status]">
                {{ ORDER_STATUS_LABELS[detail.status] }}
              </span>
            </div>

            <!-- 时间与收款信息 -->
            <dl class="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg border bg-muted/30 p-3 text-xs">
              <div>
                <dt class="text-muted-foreground">下单时间</dt>
                <dd class="mt-0.5">{{ formatDateTime(detail.createdAt) }}</dd>
              </div>
              <div>
                <dt class="text-muted-foreground">收款时间</dt>
                <dd class="mt-0.5">{{ detail.paidAt ? formatDateTime(detail.paidAt) : "—" }}</dd>
              </div>
              <div>
                <dt class="text-muted-foreground">支付方式</dt>
                <dd class="mt-0.5">
                  {{ detail.paymentMethod ? PAYMENT_METHOD_LABELS[detail.paymentMethod] : "—" }}
                </dd>
              </div>
              <div>
                <dt class="text-muted-foreground">收款人</dt>
                <dd class="mt-0.5">{{ detail.paidByName ?? "—" }}</dd>
              </div>
              <div>
                <dt class="text-muted-foreground">实收 / 找零</dt>
                <dd class="mt-0.5 tabular-nums">
                  <template v-if="detail.receivedAmount !== null">
                    {{ formatMoney(detail.receivedAmount) }} / {{ formatMoney(detail.changeAmount ?? 0) }}
                  </template>
                  <template v-else>—</template>
                </dd>
              </div>
              <div v-if="detail.status === 'CANCELLED'">
                <dt class="text-muted-foreground">取消原因</dt>
                <dd class="mt-0.5">{{ detail.cancelReason ?? "—" }}</dd>
              </div>
              <div v-if="detail.remark" class="col-span-2">
                <dt class="text-muted-foreground">整单备注</dt>
                <dd class="mt-0.5">{{ detail.remark }}</dd>
              </div>
            </dl>

            <!-- 商品明细（下单快照，退菜/划菜按有效数量展示） -->
            <div class="mt-3">
              <div class="mb-1.5 text-xs font-semibold text-muted-foreground">商品明细</div>
              <ul class="divide-y rounded-lg border">
                <li v-for="item in detailItems" :key="item.id" class="flex items-start justify-between gap-2 px-3 py-2 text-sm">
                  <div class="min-w-0">
                    <div class="truncate">
                      {{ item.goodsName }}
                      <span class="text-xs text-muted-foreground">
                        ×{{ item.pricingType === "WEIGHTED" && item.weight ? item.weight : item.quantity }}
                        <template v-if="item.skuName || (item.modifiersSnapshot?.length ?? 0) > 0">
                          （{{ [item.skuName, ...(item.modifiersSnapshot ?? []).map((m) => m.optionName)].filter(Boolean).join(" / ") }}）
                        </template>
                      </span>
                    </div>
                    <div v-if="item.remark || (item.voidedQuantity ?? 0) > 0 || item.servedAt" class="mt-0.5 text-[11px] text-muted-foreground">
                      <span v-if="item.remark">备注：{{ item.remark }} </span>
                      <span v-if="(item.voidedQuantity ?? 0) > 0" class="text-destructive">已退 {{ item.voidedQuantity }} </span>
                      <span v-if="item.servedAt" class="text-emerald-700">已上 </span>
                    </div>
                  </div>
                  <span class="shrink-0 tabular-nums">{{ formatMoney(item.lineAmount) }}</span>
                </li>
              </ul>
              <div class="mt-2 flex items-center justify-between px-1 text-sm">
                <span class="text-muted-foreground">订单金额</span>
                <span class="font-semibold tabular-nums">{{ formatMoney(detail.totalAmount) }}</span>
              </div>
              <div
                v-if="detailAdjustments.length > 0"
                class="mt-1 flex items-center justify-between px-1 text-sm"
              >
                <span class="text-muted-foreground">售后调整后净额</span>
                <span class="font-semibold tabular-nums text-amber-700">{{ formatMoney(orderNetAmount(detail)) }}</span>
              </div>
            </div>

            <!-- 售后记录 -->
            <div v-if="detailAdjustments.length > 0" class="mt-3">
              <div class="mb-1.5 text-xs font-semibold text-muted-foreground">售后记录（{{ detailAdjustments.length }}）</div>
              <ul class="space-y-1.5">
                <li v-for="adj in detailAdjustments" :key="adj.id" class="rounded-lg border px-3 py-2 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-medium">{{ ORDER_ADJUSTMENT_TYPE_LABELS[adj.type] }}</span>
                    <span class="tabular-nums text-amber-700">-{{ formatMoney(adj.amount) }}</span>
                  </div>
                  <div class="mt-0.5 text-muted-foreground">
                    {{ adj.reason }} · {{ adj.operatorName }} · {{ formatDateTime(adj.createdAt) }}
                    <template v-if="adj.approverName"> · 复核：{{ adj.approverName }}</template>
                  </div>
                  <div v-if="adj.items && adj.items.length > 0" class="mt-0.5 text-muted-foreground">
                    退菜：{{ adj.items.map((i) => `${i.goodsName}×${i.quantity}`).join("、") }}
                  </div>
                </li>
              </ul>
            </div>

            <!-- 补打操作 -->
            <div class="mt-4 flex flex-wrap items-center gap-2 border-t pt-3">
              <button
                v-if="detail.status === 'CREATED'"
                class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-55"
                :disabled="!canCashier || reprintKind !== null"
                :title="canCashier ? '未收款订单打印预结单（对账单）' : denyReason()"
                @click="runReprint(detail, 'PRECHECK')"
              >
                <Printer class="size-4" />
                {{ reprintKind === "PRECHECK" ? "打印中…" : "打印预结单" }}
              </button>
              <button
                v-if="canReprintReceipt(detail)"
                class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-55"
                :disabled="!canCashier || reprintKind !== null"
                :title="canCashier ? '按订单快照重打一张结账单（标注补打，不弹钱箱）' : denyReason()"
                @click="runReprint(detail, 'RECEIPT')"
              >
                <Printer class="size-4" />
                {{ reprintKind === "RECEIPT" ? "补打中…" : "重打结账单" }}
              </button>
              <button
                v-if="canReprintKitchen(detail)"
                class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-55"
                :disabled="!canCashier || reprintKind !== null"
                :title="canCashier ? '按分厨路由重打后厨单（标注补打）' : denyReason()"
                @click="runReprint(detail, 'KITCHEN')"
              >
                <Printer class="size-4" />
                {{ reprintKind === "KITCHEN" ? "补打中…" : "重打后厨单" }}
              </button>
              <span v-if="!canCashier" class="text-xs text-muted-foreground">{{ denyReason() }}</span>
            </div>
          </template>
        </template>
      </aside>
    </div>
  </div>
</template>