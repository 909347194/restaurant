<script setup lang="ts">
/**
 * 收款页：会话账单（订单聚合、未收款高亮）→ 逐单收款（方式/实收/找零/小票）→
 * 全清后「结账」（settle）→「清台」（close）。
 * 收款/结账/清台角色门槛：店长 + 经理（POS_ACCESS.cashier）。
 */
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { ChevronLeft, RefreshCw } from "lucide-vue-next";
import {
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  TABLE_SESSION_STATUS_LABELS,
  type Order,
} from "@restaurant/shared";
import { formatMoney, summarizeOrders } from "@/shared/utils/money";
import { formatDateTime, formatTime } from "@/shared/utils/date";
import { tableSessionApi } from "@/modules/session/api/session.api";
import PayDialog from "../components/PayDialog.vue";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const route = useRoute();
const router = useRouter();
const queryClient = useQueryClient();
const sessionId = computed(() => String(route.params.id ?? ""));

const sessionQuery = useQuery({
  queryKey: computed(() => ["table-session", sessionId.value]),
  queryFn: () => tableSessionApi.detail(sessionId.value),
  enabled: computed(() => Boolean(sessionId.value)),
  refetchInterval: 10_000,
});
const session = computed(() => sessionQuery.data.value ?? null);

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

const payOpen = ref(false);
const payTarget = ref<Order | null>(null);

function openPay(order: Order) {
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

const canSettle = computed(
  () => session.value?.status === "OPEN" && bill.value.unpaidCount === 0 && bill.value.orderCount > 0,
);
const settleHint = computed(() => {
  if (!session.value) return "";
  if (session.value.status === "SETTLED") return "已结账，等待清台";
  if (session.value.status === "CLOSED") return "会话已清台";
  if (session.value.status === "ABANDONED") return "会话已放弃";
  if (bill.value.unpaidCount > 0) return `还有 ${bill.value.unpaidCount} 张未收款订单`;
  if (bill.value.orderCount === 0) return "会话内没有订单";
  return "全部订单已收款，可以结账";
});

async function confirmSettle() {
  if (!session.value || settling.value) return;
  settling.value = true;
  try {
    await tableSessionApi.settle(session.value.id);
    toast.success("已结账，请打印小票并清台");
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
    toast.success("已清台，桌台已释放");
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
              <span class="text-lg font-semibold">{{ session.tableName }} · 收款</span>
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
      </div>
    </header>

    <div v-if="sessionQuery.isError.value" class="flex flex-1 flex-col items-center justify-center gap-2">
      <p class="text-sm text-destructive">会话加载失败</p>
      <button class="rounded-md border px-4 py-1.5 text-sm" @click="sessionQuery.refetch()">重试</button>
    </div>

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
                    <span class="text-xs text-muted-foreground">{{ formatTime(order.createdAt) }}</span>
                  </div>
                  <ul class="mt-2 space-y-1 text-sm">
                    <li v-for="item in order.items ?? []" :key="item.id" class="flex justify-between gap-3 text-xs">
                      <span class="text-muted-foreground">
                        {{ item.goodsName }}
                        <template v-if="item.skuName"> / {{ item.skuName }}</template>
                        <template v-if="item.modifiersSnapshot.length > 0">
                          / {{ item.modifiersSnapshot.map((m) => m.optionName).join("、") }}
                        </template>
                        ×
                        <template v-if="item.pricingType === 'WEIGHTED'">{{ item.weight }}{{ item.unit }}</template>
                        <template v-else>{{ item.quantity }}{{ item.unit }}</template>
                      </span>
                      <span class="tabular-nums">{{ formatMoney(item.lineAmount) }}</span>
                    </li>
                  </ul>
                </div>
                <div class="shrink-0 text-right">
                  <div class="text-xl font-semibold tabular-nums">{{ formatMoney(order.totalAmount) }}</div>
                  <button
                    v-if="order.status === 'CREATED'"
                    class="mt-2 h-10 rounded-lg bg-primary px-6 text-sm font-medium text-primary-foreground"
                    @click="openPay(order)"
                  >
                    收款
                  </button>
                  <div v-else-if="order.status !== 'CANCELLED'" class="mt-2 text-xs text-muted-foreground">
                    {{ order.paymentMethod ? PAYMENT_METHOD_LABELS[order.paymentMethod] : "已收款" }}
                    <template v-if="order.paidByName"> · {{ order.paidByName }}</template>
                    <template v-if="order.changeAmount"> · 找零 {{ formatMoney(order.changeAmount) }}</template>
                  </div>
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
            v-if="localBill.totalAmount !== bill.totalAmount"
            class="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800"
          >
            提示：订单明细合计与服务端聚合不一致，请刷新后重试
          </div>

          <div class="space-y-2 pt-2">
            <button
              class="h-12 w-full rounded-lg bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50"
              :disabled="!canSettle"
              @click="settleOpen = true"
            >
              {{ session?.status === "OPEN" ? "结账（全部已收）" : "已结账" }}
            </button>
            <p class="text-center text-xs text-muted-foreground">{{ settleHint }}</p>

            <button
              v-if="session?.status === 'SETTLED'"
              class="h-12 w-full rounded-lg border border-amber-500 bg-amber-50 text-base font-semibold text-amber-800 hover:bg-amber-100"
              @click="closeOpen = true"
            >
              清台（翻台释放桌台）
            </button>
          </div>
        </div>
      </aside>
    </div>

    <PayDialog v-model:open="payOpen" :order="payTarget" @paid="onPaid" />
    <ConfirmDialog
      v-model:open="settleOpen"
      title="结账确认"
      :description="`确认对 ${session?.tableName ?? ''} 结账？结账后会话进入待清台，不可再加菜。`"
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
