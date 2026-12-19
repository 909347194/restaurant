<script setup lang="ts">
/**
 * 点单页（会话详情）：
 * 本店在售商品（分类/搜索/规格口味/称重）→ 落单挂当前会话（暂不出纸，收款后统一出后厨单 + 小票）；
 * 本会话订单按单展示快照与状态，未收款订单可取消（退菜最小形态）；
 * 支持换桌/改人数、并台、进入收款页。
 */
import { computed, onUnmounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { ChevronLeft, GitMerge, RefreshCw, Search, Users } from "lucide-vue-next";
import {
  POS_ACCESS,
  TABLE_SESSION_ACTIVE_STATUSES,
  TABLE_SESSION_SOURCE_LABELS,
  TABLE_SESSION_STATUS_LABELS,
  type GoodsSku,
  type OptionGroup,
  type Order,
  type StoreGoods,
} from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { elapsedMinutes, formatDateTime } from "@/shared/utils/date";
import { fetchAllPages } from "@/shared/utils/fetch-all-pages";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { usePosStore } from "@/stores/pos.store";
import { storeApi } from "@/modules/store/api/store.api";
import { tableSessionApi } from "@/modules/session/api/session.api";
import { orderApi } from "../api/order.api";
import { createCartLine, toCreateOrderItems, type CartLine } from "../cart";
import OrderCart from "../components/OrderCart.vue";
import SessionOrderList from "../components/SessionOrderList.vue";
import ProductConfigDialog from "../components/ProductConfigDialog.vue";
import SessionEditDialog from "../components/SessionEditDialog.vue";
import MergeTableDialog from "../components/MergeTableDialog.vue";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import ErrorState from "@/shared/feedback/ErrorState.vue";

const route = useRoute();
const router = useRouter();
const queryClient = useQueryClient();
const authStore = useAuthStore();
const posStore = usePosStore();
const sessionId = computed(() => String(route.params.id ?? ""));
const canCheckout = computed(() => authStore.hasAnyRole(POS_ACCESS.cashier));

const sessionQuery = useQuery({
  queryKey: computed(() => ["table-session", sessionId.value]),
  queryFn: () => tableSessionApi.detail(sessionId.value),
  enabled: computed(() => Boolean(sessionId.value)),
  refetchInterval: 15_000,
});
const session = computed(() => sessionQuery.data.value ?? null);
const orders = computed<Order[]>(() =>
  [...(session.value?.orders ?? [])].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  ),
);

const storeId = computed(() => session.value?.storeId ?? posStore.storeId);

/**
 * 拉取全店在售商品：后端 pageSize 上限 100，只取首页会漏掉后面的商品、搜索也只覆盖首页。
 * 这里分页拉全量（有限并发 + 1000 条上限），分类/关键词在本地全量上过滤。
 */
const storeGoodsQuery = useQuery({
  queryKey: computed(() => ["pos-store-goods", storeId.value]),
  queryFn: () =>
    fetchAllPages(
      (page, pageSize) => storeApi.storeGoods(storeId.value, { page, pageSize, status: "ON_SALE" }),
      { pageSize: 100, maxItems: 1000, concurrency: 3 },
    ),
  enabled: computed(() => Boolean(storeId.value)),
});
const products = computed<StoreGoods[]>(() => storeGoodsQuery.data.value ?? []);

const keyword = ref("");
const activeCategory = ref("全部");
const categories = computed(() => {
  const set = new Set<string>();
  for (const item of products.value) set.add(item.goods?.category?.trim() || "未分类");
  return ["全部", ...Array.from(set)];
});
const visibleProducts = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return products.value.filter((item) => {
    const category = item.goods?.category?.trim() || "未分类";
    if (activeCategory.value !== "全部" && category !== activeCategory.value) return false;
    if (!kw) return true;
    const name = item.goods?.name?.toLowerCase() ?? "";
    const code = item.goods?.code?.toLowerCase() ?? "";
    return name.includes(kw) || code.includes(kw);
  });
});

// ---------- 购物车 ----------
const cart = ref<CartLine[]>([]);

function addLine(line: CartLine) {
  const existing = cart.value.find((item) => item.key === line.key);
  if (!existing) {
    cart.value = [...cart.value, line];
    return;
  }
  cart.value = cart.value.map((item) => {
    if (item.key !== line.key) return item;
    if (item.pricingType === "WEIGHTED") {
      return { ...item, weight: Math.round((item.weight + line.weight) * 1000) / 1000 };
    }
    return { ...item, qty: item.qty + line.qty };
  });
}

function updateLine(line: CartLine) {
  cart.value = cart.value.map((item) => (item.key === line.key ? line : item));
}

function removeLine(key: string) {
  cart.value = cart.value.filter((item) => item.key !== key);
}

function addSimple(storeGoods: StoreGoods) {
  addLine(createCartLine({ storeGoods, qty: 1 }));
}

// ---------- 商品配置弹窗 ----------
const configOpen = ref(false);
const configTarget = ref<StoreGoods | null>(null);
const configSkus = ref<GoodsSku[]>([]);
const configGroups = ref<OptionGroup[]>([]);
const configLoading = ref(false);

async function onProductClick(storeGoods: StoreGoods) {
  if (!storeGoods.goodsId) return;
  configLoading.value = true;
  try {
    const [skus, groups] = await Promise.all([
      storeApi.skus(storeGoods.goodsId),
      storeApi.optionGroups(storeGoods.goodsId),
    ]);
    const hasSkus = skus.some((s) => s.status === "ENABLED");
    const hasGroups = groups.some(
      (g) => g.status === "ENABLED" && (g.options ?? []).some((o) => o.status === "ENABLED"),
    );
    const pricingType = storeGoods.goods?.pricingType ?? "FIXED";
    if (hasSkus || hasGroups || pricingType === "WEIGHTED") {
      configTarget.value = storeGoods;
      configSkus.value = skus;
      configGroups.value = groups;
      configOpen.value = true;
    } else {
      addSimple(storeGoods);
    }
  } catch {
    // 请求层已提示
  } finally {
    configLoading.value = false;
  }
}

function onConfigConfirm(payload: { skuId: string | null; optionIds: string[]; weight: number }) {
  const target = configTarget.value;
  if (!target) return;
  const sku = configSkus.value.find((s) => s.id === payload.skuId) ?? null;
  const optionNames: string[] = [];
  let adjust = sku?.priceAdjust ?? 0;
  for (const group of configGroups.value) {
    for (const option of group.options ?? []) {
      if (payload.optionIds.includes(option.id)) {
        optionNames.push(option.name);
        adjust += option.priceAdjust;
      }
    }
  }
  addLine(
    createCartLine({
      storeGoods: target,
      skuId: sku?.id ?? null,
      skuName: sku?.name ?? null,
      optionIds: payload.optionIds,
      optionNames,
      priceAdjust: Math.round(adjust * 100) / 100,
      qty: 1,
      weight: payload.weight,
    }),
  );
}

// ---------- 落单 ----------
const submitting = ref(false);

async function submitOrder(remark: string) {
  const current = session.value;
  if (!current || cart.value.length === 0 || submitting.value) return;
  const items = toCreateOrderItems(cart.value);
  if (items.length === 0) {
    toast.warning("请先填写数量或重量");
    return;
  }
  submitting.value = true;
  try {
    const order = await orderApi.create({
      storeId: current.storeId,
      tableSessionId: current.id,
      tableNo: current.tableName,
      dineType: "DINE_IN",
      items,
      ...(remark.trim() ? { remark: remark.trim() } : {}),
    });
    toast.success(`已落单 ${order.orderNo}`);
    cart.value = [];
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
      queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    ]);
  } catch {
    // 请求层已提示
  } finally {
    submitting.value = false;
  }
}

// ---------- 取消订单（退菜最小形态） ----------
const cancelOpen = ref(false);
const cancelTarget = ref<Order | null>(null);
const cancellingId = ref<string | null>(null);

function askCancel(order: Order) {
  cancelTarget.value = order;
  cancelOpen.value = true;
}

async function confirmCancel() {
  const order = cancelTarget.value;
  if (!order) return;
  cancellingId.value = order.id;
  try {
    await orderApi.updateStatus(order.id, { status: "CANCELLED" });
    toast.success(`订单 ${order.orderNo} 已取消`);
    cancelOpen.value = false;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
      queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    ]);
  } catch {
    // 请求层已提示
  } finally {
    cancellingId.value = null;
  }
}

// ---------- 换桌/改人数、并台 ----------
const editOpen = ref(false);
const mergeOpen = ref(false);

const tablesQuery = useQuery({
  queryKey: computed(() => ["dining-tables", storeId.value]),
  queryFn: () => storeApi.tables(storeId.value),
  enabled: computed(() => Boolean(storeId.value) && (editOpen.value || mergeOpen.value)),
});

const sessionsQuery = useQuery({
  queryKey: computed(() => ["table-sessions", storeId.value, "ALL"]),
  queryFn: () => tableSessionApi.list({ storeId: storeId.value }),
  enabled: computed(() => Boolean(storeId.value) && (editOpen.value || mergeOpen.value)),
});

const occupiedOpenTableIds = computed(
  () =>
    new Set(
      (sessionsQuery.data.value ?? [])
        // 占用态含「待清台（SETTLED）」：与后端唯一占用约束一致，避免换桌选到待清台桌被 409
        .filter((s) => TABLE_SESSION_ACTIVE_STATUSES.includes(s.status) && s.id !== sessionId.value)
        .map((s) => s.tableId),
    ),
);
const availableTables = computed(() =>
  (tablesQuery.data.value ?? []).filter(
    (t) => t.status === "ENABLED" && (t.id === session.value?.tableId || !occupiedOpenTableIds.value.has(t.id)),
  ),
);
const mergeCandidates = computed(() =>
  (sessionsQuery.data.value ?? []).filter((s) => s.status === "OPEN" && s.id !== sessionId.value),
);

async function onSessionChanged() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
    queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    queryClient.invalidateQueries({ queryKey: ["dining-tables"] }),
  ]);
}

async function onMerged() {
  await queryClient.invalidateQueries({ queryKey: ["table-sessions"] });
  await router.replace({ name: "tables" });
}

function goCheckout() {
  if (!session.value) return;
  if (!canCheckout.value) {
    toast.warning("收款/结账需店长或经理权限");
    return;
  }
  void router.push({ name: "session-checkout", params: { id: session.value.id } });
}

const now = ref(Date.now());
const nowTimer = setInterval(() => {
  now.value = Date.now();
}, 30_000);
onUnmounted(() => clearInterval(nowTimer));
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <!-- 会话头部 -->
    <header class="flex shrink-0 items-center justify-between gap-3 border-b bg-card px-4 py-2.5">
      <div class="flex min-w-0 items-center gap-3">
        <button class="flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted" @click="router.push({ name: 'tables' })">
          <ChevronLeft class="size-4" />
          桌台
        </button>
        <template v-if="session">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-lg font-semibold">{{ session.tableName }}</span>
              <span class="rounded bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                {{ TABLE_SESSION_STATUS_LABELS[session.status] }}
              </span>
              <span v-if="session.remark" class="truncate text-xs text-muted-foreground">备注：{{ session.remark }}</span>
            </div>
            <div class="text-xs text-muted-foreground">
              {{ session.partySize }} 人 · {{ session.openedByName }} · {{ TABLE_SESSION_SOURCE_LABELS[session.source] }} ·
              已用餐 {{ elapsedMinutes(session.openedAt, now) }} 分钟 · 开台 {{ formatDateTime(session.openedAt) }}
            </div>
          </div>
        </template>
        <span v-else class="text-sm text-muted-foreground">加载会话…</span>
      </div>

      <div v-if="session" class="flex shrink-0 items-center gap-3">
        <div class="text-right">
          <div class="text-xs text-muted-foreground">应收 / 未收</div>
          <div class="text-sm font-semibold tabular-nums">
            {{ formatMoney(session.totalAmount) }}
            <span v-if="session.unpaidAmount > 0" class="ml-1 text-destructive">
              未收 {{ formatMoney(session.unpaidAmount) }}
            </span>
          </div>
        </div>
        <button class="flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm hover:bg-muted" @click="editOpen = true">
          <Users class="size-4" />
          换桌/改人数
        </button>
        <button class="flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm hover:bg-muted" @click="mergeOpen = true">
          <GitMerge class="size-4" />
          并台
        </button>
        <button
          class="flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          :disabled="!canCheckout"
          :title="canCheckout ? '' : '收款需店长或经理权限'"
          @click="goCheckout"
        >
          去收款
        </button>
      </div>
    </header>

    <div v-if="sessionQuery.isError.value" class="flex flex-1 flex-col items-center justify-center gap-2">
      <p class="text-sm text-destructive">会话加载失败</p>
      <button class="rounded-md border px-4 py-1.5 text-sm" @click="sessionQuery.refetch()">重试</button>
    </div>

    <div v-else class="flex min-h-0 flex-1">
      <!-- 商品分类 -->
      <aside class="flex w-24 shrink-0 flex-col gap-1 overflow-y-auto border-r bg-card p-2">
        <button
          v-for="category in categories"
          :key="category"
          class="rounded-lg px-2 py-3 text-sm transition-colors"
          :class="activeCategory === category ? 'bg-primary text-primary-foreground font-medium' : 'hover:bg-muted'"
          @click="activeCategory = category"
        >
          {{ category }}
        </button>
      </aside>

      <!-- 商品网格 -->
      <section class="flex min-w-0 flex-1 flex-col">
        <div class="flex shrink-0 items-center gap-2 border-b bg-card px-4 py-2.5">
          <div class="relative flex-1">
            <Search class="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              v-model="keyword"
              type="text"
              placeholder="搜索商品名称 / 编码"
              class="h-10 w-full rounded-lg border pl-9 pr-3 text-sm outline-none focus-visible:border-ring"
            />
          </div>
          <button class="rounded-md border p-2 hover:bg-muted" title="刷新商品" @click="storeGoodsQuery.refetch()">
            <RefreshCw class="size-4" />
          </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-4">
          <p v-if="storeGoodsQuery.isPending.value" class="py-16 text-center text-sm text-muted-foreground">
            加载在售商品…
          </p>
          <ErrorState
            v-else-if="storeGoodsQuery.isError.value"
            class="py-16"
            :message="storeGoodsQuery.error.value instanceof Error ? storeGoodsQuery.error.value.message : '在售商品加载失败'"
            @retry="storeGoodsQuery.refetch()"
          />
          <p v-else-if="visibleProducts.length === 0" class="py-16 text-center text-sm text-muted-foreground">
            {{ keyword.trim() || activeCategory !== "全部" ? "没有匹配的商品" : "本店暂无在售商品" }}
          </p>
          <div v-else class="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
            <button
              v-for="item in visibleProducts"
              :key="item.id"
              class="flex min-h-[104px] flex-col justify-between rounded-xl border bg-card p-3 text-left shadow-xs transition-all hover:border-primary/60 active:scale-[0.99]"
              :disabled="configLoading"
              @click="onProductClick(item)"
            >
              <div class="flex items-start justify-between gap-2">
                <span class="line-clamp-2 text-sm font-medium">{{ item.goods?.name ?? "未知商品" }}</span>
                <span
                  v-if="item.goods?.pricingType === 'WEIGHTED'"
                  class="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800"
                >
                  称重
                </span>
              </div>
              <div class="flex items-end justify-between">
                <span class="text-lg font-semibold text-primary tabular-nums">
                  {{ formatMoney(item.price) }}
                </span>
                <span class="text-xs text-muted-foreground">/ {{ item.goods?.unit ?? "份" }}</span>
              </div>
            </button>
          </div>
        </div>
      </section>

      <!-- 右侧：本会话订单 + 购物车 -->
      <aside class="flex w-[400px] shrink-0 flex-col border-l bg-muted/30 2xl:w-[440px]">
        <div class="flex shrink-0 items-center justify-between border-b bg-card px-4 py-3">
          <span class="text-sm font-semibold">本会话订单（{{ orders.length }}）</span>
          <span class="text-xs text-muted-foreground">
            已收 {{ formatMoney(session?.paidAmount ?? 0) }} / 未收 {{ formatMoney(session?.unpaidAmount ?? 0) }}
          </span>
        </div>
        <SessionOrderList :orders="orders" :cancelling-id="cancellingId" @cancel="askCancel" />
        <OrderCart
          :lines="cart"
          :submitting="submitting"
          :table-name="session?.tableName ?? ''"
          @update-line="updateLine"
          @remove-line="removeLine"
          @clear="cart = []"
          @submit="submitOrder"
        />
      </aside>
    </div>

    <ProductConfigDialog
      v-model:open="configOpen"
      :store-goods="configTarget"
      :skus="configSkus"
      :option-groups="configGroups"
      @confirm="onConfigConfirm"
    />
    <SessionEditDialog
      v-model:open="editOpen"
      :session="session"
      :tables="availableTables"
      @saved="onSessionChanged"
    />
    <MergeTableDialog
      v-model:open="mergeOpen"
      :session="session"
      :candidates="mergeCandidates"
      @merged="onMerged"
    />
    <ConfirmDialog
      v-model:open="cancelOpen"
      title="取消订单"
      :description="`确认取消订单 ${cancelTarget?.orderNo ?? ''}？取消后该单商品不再制作与收款，不可恢复。`"
      confirm-text="确认取消"
      danger
      :loading="cancellingId !== null"
      @confirm="confirmCancel"
    />
  </div>
</template>
