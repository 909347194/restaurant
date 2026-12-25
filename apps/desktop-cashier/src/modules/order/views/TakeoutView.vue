<script setup lang="ts">
/**
 * 外带 / 快单（收银台）：不挂桌台会话的 TAKEOUT 订单，补上「门店前台只能开堂食、外带只能让顾客扫码/员工掏手机」的缺口。
 *
 * 链路与堂食完全同源：
 * - 建单：选品（规格/口味/称重）→ 购物车 → POST /orders（dineType=TAKEOUT，不传 tableSessionId）
 *   → 后厨单/不挂会话的 KDS 推送按门店「出单时机」走既有收款触发逻辑；
 * - 收款：复用 PayDialog（支付方式/实收/找零，服务端算）→ 结账单/后厨单/KDS/库存扣减同一收款链路；
 * - 撤销/上菜：待收款单可整单取消（原因必填）；已收款待取单可整单「标记已上 / 撤销已上」
 *   （订单级 PATCH /orders/:id/served-items，仅 TAKEOUT 单可用）。
 * 权限：建单与 App 外带同一前厅写（pos:floor:write），收款同 pos:cashier:write；
 * 总部只读账号（超管/财务）沿用 oversightOnly：只读说明，不建单不收款。
 */
import { computed, ref, watch } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { CheckCheck, ChevronDown, ChevronUp, Eye, RefreshCw, Search, Undo2 } from "lucide-vue-next";
import {
  ORDER_STATUS_LABELS,
  resolveTopCategoryId,
  topLevelCategories,
  type GoodsSku,
  type OptionGroup,
  type Order,
  type StoreGoods,
} from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { formatDateTime } from "@/shared/utils/date";
import { fetchAllPages } from "@/shared/utils/fetch-all-pages";
import {
  usePosAccess,
  POS_CASHIER_DENIED_HINT,
  POS_FLOOR_DENIED_HINT,
  POS_OVERSIGHT_HINT,
} from "@/modules/auth/pos-access";
import { usePosStore } from "@/stores/pos.store";
import { storeApi } from "@/modules/store/api/store.api";
import { orderApi } from "../api/order.api";
import { createCartLine, toCreateOrderItems, type CartLine } from "../cart";
import { loadCart, saveCart } from "../cart-storage";
import OrderCart from "../components/OrderCart.vue";
import ProductConfigDialog from "../components/ProductConfigDialog.vue";
import PayDialog from "@/modules/checkout/components/PayDialog.vue";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const queryClient = useQueryClient();
const posStore = usePosStore();
const storeId = computed(() => posStore.storeId);
const { canFloor, canCashier, oversightOnly } = usePosAccess();

// ---------- 门店出单时机（落单是否立刻出后厨单）----------
const storesQuery = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const kitchenPrintTiming = computed(
  () => storesQuery.data.value?.find((s) => s.id === storeId.value)?.kitchenPrintTiming ?? "ON_ORDER",
);

// ---------- 在售商品（与点单页同一口径：分状态分页拉全量，本地过滤）----------
const storeGoodsQuery = useQuery({
  queryKey: computed(() => ["pos-store-goods", storeId.value]),
  queryFn: async () => {
    const [onSale, soldOut] = await Promise.all([
      fetchAllPages(
        (page, pageSize) => storeApi.storeGoods(storeId.value, { page, pageSize, status: "ON_SALE" }),
        { pageSize: 100, maxItems: 1000, concurrency: 3 },
      ),
      fetchAllPages(
        (page, pageSize) => storeApi.storeGoods(storeId.value, { page, pageSize, status: "SOLD_OUT" }),
        { pageSize: 100, maxItems: 1000, concurrency: 3 },
      ),
    ]);
    return [...onSale, ...soldOut];
  },
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 30_000,
});
const products = computed<StoreGoods[]>(() => storeGoodsQuery.data.value ?? []);
const onSaleProducts = computed(() => products.value.filter((item) => item.status === "ON_SALE"));
const soldOutProducts = computed(() => products.value.filter((item) => item.status === "SOLD_OUT"));

const UNCATEGORIZED = "__uncategorized__";
const categoriesQuery = useQuery({
  queryKey: ["categories"],
  queryFn: () => storeApi.categories(),
  staleTime: 5 * 60_000,
});
const categoryTree = computed(() => categoriesQuery.data.value ?? []);
function topCategoryIdOf(item: StoreGoods): string {
  return resolveTopCategoryId(item.goods?.categoryId, categoryTree.value) ?? UNCATEGORIZED;
}
const hasUncategorized = computed(
  () =>
    categoryTree.value.length > 0 &&
    products.value.some((item) => topCategoryIdOf(item) === UNCATEGORIZED),
);
const categoryTabs = computed(() => [
  { id: "all", name: "全部" },
  ...topLevelCategories(categoryTree.value).map((c) => ({ id: c.id, name: c.name })),
  ...(hasUncategorized.value ? [{ id: UNCATEGORIZED, name: "未分类" }] : []),
]);
const keyword = ref("");
const activeCategory = ref("all");
function matchFilter(item: StoreGoods): boolean {
  const kw = keyword.value.trim().toLowerCase();
  if (activeCategory.value !== "all" && topCategoryIdOf(item) !== activeCategory.value) return false;
  if (!kw) return true;
  const name = item.goods?.name?.toLowerCase() ?? "";
  const code = item.goods?.code?.toLowerCase() ?? "";
  return name.includes(kw) || code.includes(kw);
}
const visibleProducts = computed(() => onSaleProducts.value.filter(matchFilter));
const visibleSoldOut = computed(() => soldOutProducts.value.filter(matchFilter));

// ---------- 外带购物车（sessionStorage 键取 `takeout`，与桌台会话 uuid 键不冲突）----------
const CART_KEY = "takeout";
const cart = ref<CartLine[]>(loadCart(CART_KEY));
watch(
  cart,
  (lines) => {
    saveCart(CART_KEY, lines);
  },
  { deep: true },
);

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
function clearCart() {
  cart.value = [];
}

// ---------- 商品配置弹窗（规格/选项/称重，与点单页同一组件）----------
const configOpen = ref(false);
const configTarget = ref<StoreGoods | null>(null);
const configSkus = ref<GoodsSku[]>([]);
const configGroups = ref<OptionGroup[]>([]);
const configLoading = ref(false);

async function onProductClick(storeGoods: StoreGoods) {
  if (oversightOnly.value) {
    toast.info(POS_OVERSIGHT_HINT);
    return;
  }
  if (!canFloor.value) {
    toast.warning(POS_FLOOR_DENIED_HINT);
    return;
  }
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
      addLine(createCartLine({ storeGoods, qty: 1 }));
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

// ---------- 落单（幂等键前缀 takeout:，与 pos:/consumer: 区分命名空间）----------
const submitting = ref(false);
let submitIntent: { sig: string; key: string } | null = null;
function resolveRequestKey(sig: string): string {
  if (!submitIntent || submitIntent.sig !== sig) {
    const raw =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    submitIntent = { sig, key: `takeout:${raw}` };
  }
  return submitIntent.key;
}

const takeoutQueryKey = computed(() => ["pos-takeout-orders", storeId.value]);

async function submitOrder(remark: string) {
  if (!storeId.value || cart.value.length === 0 || submitting.value) return;
  if (oversightOnly.value) {
    toast.info(POS_OVERSIGHT_HINT);
    return;
  }
  if (!canFloor.value) {
    toast.warning(POS_FLOOR_DENIED_HINT);
    return;
  }
  const items = toCreateOrderItems(cart.value);
  if (items.length === 0) {
    toast.warning("请先填写数量或重量");
    return;
  }
  submitting.value = true;
  try {
    const payload = {
      storeId: storeId.value,
      dineType: "TAKEOUT" as const,
      items,
      ...(remark.trim() ? { remark: remark.trim() } : {}),
    };
    const order = await orderApi.create({
      ...payload,
      clientRequestId: resolveRequestKey(JSON.stringify(payload)),
    });
    submitIntent = null;
    toast.success(
      kitchenPrintTiming.value === "ON_ORDER"
        ? `外带单 ${order.orderNo} 已落单，后厨单已交打印，待收款`
        : `外带单 ${order.orderNo} 已落单（收款后出后厨单），待收款`,
    );
    cart.value = [];
    await queryClient.invalidateQueries({ queryKey: takeoutQueryKey.value });
  } catch {
    // 请求层已提示
  } finally {
    submitting.value = false;
  }
}

// ---------- 外带单列表：待收款 / 已收款待取（一次取最近 50 单，端上分桶）----------
const takeoutQuery = useQuery({
  queryKey: takeoutQueryKey,
  queryFn: () =>
    orderApi.list({
      storeId: storeId.value,
      dineType: "TAKEOUT",
      page: 1,
      pageSize: 50,
    }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 15_000,
});
const takeoutOrders = computed<Order[]>(() => takeoutQuery.data.value?.list ?? []);
const pendingOrders = computed(() => takeoutOrders.value.filter((o) => o.status === "CREATED"));
const servingOrders = computed(() =>
  takeoutOrders.value.filter((o) => o.status === "PAID" || o.status === "PREPARING"),
);

// ---------- 收款（复用结账页同一收款弹窗）----------
const payOpen = ref(false);
const payTarget = ref<Order | null>(null);
function openPay(order: Order) {
  if (oversightOnly.value) {
    toast.info(POS_OVERSIGHT_HINT);
    return;
  }
  if (!canCashier.value) {
    toast.warning(POS_CASHIER_DENIED_HINT);
    return;
  }
  payTarget.value = order;
  payOpen.value = true;
}
async function onPaid() {
  payTarget.value = null;
  await queryClient.invalidateQueries({ queryKey: takeoutQueryKey.value });
}

// ---------- 取消未收款外带单（原因必填，与点单页整单取消同口径）----------
const cancelOpen = ref(false);
const cancelTarget = ref<Order | null>(null);
const cancelReason = ref("");
const cancellingId = ref<string | null>(null);
function askCancel(order: Order) {
  if (!canFloor.value) {
    toast.warning(POS_FLOOR_DENIED_HINT);
    return;
  }
  cancelTarget.value = order;
  cancelReason.value = "";
  cancelOpen.value = true;
}
async function confirmCancel() {
  const order = cancelTarget.value;
  if (!order || cancellingId.value) return;
  const reason = cancelReason.value.trim();
  if (reason.length < 2) {
    toast.warning("请填写取消原因（至少 2 个字）");
    return;
  }
  cancellingId.value = order.id;
  try {
    await orderApi.updateStatus(order.id, { status: "CANCELLED", reason });
    toast.success(`外带单 ${order.orderNo} 已取消`);
    cancelOpen.value = false;
    await queryClient.invalidateQueries({ queryKey: takeoutQueryKey.value });
  } catch {
    // 请求层已提示
  } finally {
    cancellingId.value = null;
  }
}

// ---------- 已收款待取：展开明细 + 整单标记已上 / 撤销已上 ----------
const expandedId = ref<string | null>(null);
const detailQuery = useQuery({
  queryKey: computed(() => ["pos-takeout-order-detail", expandedId.value]),
  queryFn: () => orderApi.detail(expandedId.value as string),
  enabled: computed(() => Boolean(expandedId.value)),
});
const expandedOrder = computed<Order | null>(() => detailQuery.data.value ?? null);
const servePending = ref(false);

function toggleExpand(order: Order) {
  expandedId.value = expandedId.value === order.id ? null : order.id;
}
function activeItems(o: Order | null) {
  return (o?.items ?? []).filter((i) => i.quantity - (i.voidedQuantity ?? 0) > 0);
}
async function setServed(order: Order, served: boolean) {
  if (servePending.value) return;
  if (!canFloor.value) {
    toast.warning(POS_FLOOR_DENIED_HINT);
    return;
  }
  const detail = expandedOrder.value?.id === order.id ? expandedOrder.value : await orderApi.detail(order.id);
  const ids = activeItems(detail)
    .filter((i) => (served ? !i.servedAt : Boolean(i.servedAt)))
    .map((i) => i.id);
  if (ids.length === 0) {
    toast.info(served ? "该外带单菜品都已标记上齐" : "该外带单没有已上的菜品");
    return;
  }
  servePending.value = true;
  try {
    await orderApi.setServedItems(order.id, { itemIds: ids, served });
    toast.success(served ? `外带单 ${order.orderNo} 已标记上齐` : `外带单 ${order.orderNo} 已撤销上菜标记`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: respKeyOf(order.id) }),
      queryClient.invalidateQueries({ queryKey: takeoutQueryKey.value }),
    ]);
  } catch {
    // 请求层已提示
  } finally {
    servePending.value = false;
  }
}
function respKeyOf(orderId: string) {
  return ["pos-takeout-order-detail", orderId] as const;
}
function isAllServed(order: Order): boolean {
  if (expandedOrder.value?.id !== order.id) return false;
  const items = activeItems(expandedOrder.value);
  return items.length > 0 && items.every((i) => Boolean(i.servedAt));
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between gap-3 border-b bg-card px-4 py-2.5">
      <div class="min-w-0">
        <h1 class="text-lg font-semibold">外带 / 快单</h1>
        <p class="text-xs text-muted-foreground">
          不挂桌台：落单 → 待收款外带单 → 收款；收款后后厨单/结账单/KDS 与堂食同一条收款链路
        </p>
      </div>
      <button class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted" @click="takeoutQuery.refetch()">
        <RefreshCw class="size-4" />
        刷新外带单
      </button>
    </header>

    <div
      v-if="oversightOnly"
      class="flex shrink-0 items-start gap-2 border-b border-sky-300/70 bg-sky-50 px-4 py-2 text-xs leading-relaxed text-sky-900"
    >
      <Eye class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ POS_OVERSIGHT_HINT }}</span>
    </div>

    <div class="flex min-h-0 flex-1">
      <!-- 分类 -->
      <aside class="flex w-24 shrink-0 flex-col gap-1 overflow-y-auto border-r bg-card p-2">
        <button
          v-for="category in categoryTabs"
          :key="category.id"
          class="rounded-lg px-2 py-3 text-sm transition-colors"
          :class="activeCategory === category.id ? 'bg-primary font-medium text-primary-foreground' : 'hover:bg-muted'"
          @click="activeCategory = category.id"
        >
          {{ category.name }}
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
          <p
            v-else-if="storeGoodsQuery.isError.value"
            class="py-16 text-center text-sm text-destructive"
          >
            在售商品加载失败，请点右上角刷新重试
          </p>
          <p
            v-else-if="visibleProducts.length === 0 && visibleSoldOut.length === 0"
            class="py-16 text-center text-sm text-muted-foreground"
          >
            {{ keyword.trim() || activeCategory !== "all" ? "没有匹配的商品" : "本店暂无在售商品" }}
          </p>
          <template v-else>
            <div v-if="visibleProducts.length > 0" class="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
              <button
                v-for="item in visibleProducts"
                :key="item.id"
                class="flex min-h-[96px] flex-col justify-between rounded-xl border bg-card p-3 text-left shadow-xs transition-all hover:border-primary/60 active:scale-[0.99] disabled:opacity-60"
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
                <span class="text-lg font-semibold tabular-nums text-primary">{{ formatMoney(item.price) }}</span>
              </button>
            </div>

            <div v-if="visibleSoldOut.length > 0" class="mt-4">
              <div class="mb-2 text-xs font-medium text-muted-foreground">已沽清（{{ visibleSoldOut.length }}）</div>
              <div class="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
                <div
                  v-for="item in visibleSoldOut"
                  :key="item.id"
                  class="flex min-h-[60px] items-center justify-between gap-2 rounded-xl border border-dashed bg-muted/40 p-3"
                >
                  <p class="truncate text-sm text-muted-foreground">{{ item.goods?.name ?? "未知商品" }}</p>
                  <span class="shrink-0 text-xs text-muted-foreground">今日已沽清</span>
                </div>
              </div>
            </div>
          </template>
        </div>
      </section>

      <!-- 右侧：外带单 + 购物车 -->
      <aside class="flex w-[400px] shrink-0 flex-col border-l bg-muted/30 2xl:w-[440px]">
        <div class="min-h-0 flex-1 overflow-y-auto">
          <!-- 待收款 -->
          <div class="flex items-center justify-between border-b bg-card px-4 py-3">
            <span class="text-sm font-semibold">待收款外带单（{{ pendingOrders.length }}）</span>
            <span class="text-xs text-muted-foreground">最近 50 单</span>
          </div>
          <div class="space-y-2 p-3">
            <p v-if="takeoutQuery.isPending.value" class="py-4 text-center text-xs text-muted-foreground">加载外带单…</p>
            <p v-else-if="pendingOrders.length === 0" class="py-4 text-center text-xs text-muted-foreground">
              暂无待收款外带单
            </p>
            <div
              v-for="order in pendingOrders"
              :key="order.id"
              class="rounded-lg border bg-card p-3"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-semibold">{{ order.orderNo }}</span>
                <span class="text-base font-semibold tabular-nums text-primary">{{ formatMoney(order.totalAmount) }}</span>
              </div>
              <div class="mt-0.5 text-xs text-muted-foreground">
                {{ formatDateTime(order.createdAt) }} · {{ ORDER_STATUS_LABELS[order.status] }}
                <span v-if="order.remark"> · 备注：{{ order.remark }}</span>
              </div>
              <div class="mt-2 flex items-center justify-end gap-2">
                <button
                  class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
                  :disabled="cancellingId === order.id"
                  @click="askCancel(order)"
                >
                  取消
                </button>
                <button
                  class="rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  :disabled="!canCashier"
                  :title="canCashier ? '' : oversightOnly ? POS_OVERSIGHT_HINT : POS_CASHIER_DENIED_HINT"
                  @click="openPay(order)"
                >
                  收款
                </button>
              </div>
            </div>
          </div>

          <!-- 已收款待取 -->
          <div class="flex items-center justify-between border-y bg-card px-4 py-3">
            <span class="text-sm font-semibold">已收款待取（{{ servingOrders.length }}）</span>
            <span class="text-xs text-muted-foreground">已收款 / 制作中</span>
          </div>
          <div class="space-y-2 p-3">
            <p v-if="servingOrders.length === 0" class="py-4 text-center text-xs text-muted-foreground">
              暂无已收款待取外带单
            </p>
            <div v-for="order in servingOrders" :key="order.id" class="rounded-lg border bg-card p-3">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <span class="text-sm font-semibold">{{ order.orderNo }}</span>
                  <span class="ml-2 text-xs text-muted-foreground">{{ ORDER_STATUS_LABELS[order.status] }}</span>
                </div>
                <span class="text-base font-semibold tabular-nums">{{ formatMoney(order.totalAmount) }}</span>
              </div>
              <div class="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{{ formatDateTime(order.paidAt ?? order.createdAt) }}</span>
                <button class="flex items-center gap-1 text-primary hover:underline" @click="toggleExpand(order)">
                  {{ expandedId === order.id ? "收起明细" : "菜品明细 / 上菜" }}
                  <ChevronUp v-if="expandedId === order.id" class="size-3.5" />
                  <ChevronDown v-else class="size-3.5" />
                </button>
              </div>

              <div v-if="expandedId === order.id" class="mt-2 border-t pt-2">
                <p v-if="detailQuery.isPending.value" class="py-2 text-center text-xs text-muted-foreground">加载明细…</p>
                <template v-else-if="expandedOrder && expandedOrder.id === order.id">
                  <ul class="space-y-1">
                    <li
                      v-for="item in activeItems(expandedOrder)"
                      :key="item.id"
                      class="flex items-center justify-between gap-2 text-xs"
                    >
                      <span class="min-w-0 truncate">
                        {{ item.goodsName }}
                        <span class="text-muted-foreground">
                          ×{{ item.pricingType === "WEIGHTED" && item.weight ? item.weight : item.quantity }}
                          <template v-if="item.skuName || (item.modifiersSnapshot?.length ?? 0) > 0">
                            （{{ [item.skuName, ...(item.modifiersSnapshot ?? []).map((m) => m.optionName)].filter(Boolean).join(" / ") }}）
                          </template>
                        </span>
                      </span>
                      <span
                        class="shrink-0 rounded px-1.5 py-0.5 text-[11px]"
                        :class="item.servedAt ? 'bg-emerald-50 text-emerald-700' : 'bg-muted text-muted-foreground'"
                      >
                        {{ item.servedAt ? "已上" : "待取" }}
                      </span>
                    </li>
                  </ul>
                  <div class="mt-2 flex items-center justify-end gap-2">
                    <button
                      v-if="isAllServed(order)"
                      class="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
                      :disabled="servePending"
                      @click="setServed(order, false)"
                    >
                      <Undo2 class="size-3.5" />
                      撤销已上
                    </button>
                    <button
                      v-else
                      class="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
                      :disabled="servePending"
                      @click="setServed(order, true)"
                    >
                      <CheckCheck class="size-3.5" />
                      全部标记已上
                    </button>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </div>

        <!-- 新建外带单 -->
        <OrderCart
          :lines="cart"
          :submitting="submitting"
          table-name="外带"
          :print-timing="kitchenPrintTiming"
          :locked="false"
          @update-line="updateLine"
          @remove-line="removeLine"
          @clear="clearCart"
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

    <PayDialog v-model:open="payOpen" :order="payTarget" @paid="onPaid" />

    <ConfirmDialog
      v-model:open="cancelOpen"
      title="取消外带单"
      :description="`确认取消外带单 ${cancelTarget?.orderNo ?? ''}？取消后该单商品不再制作与收款，不可恢复。`"
      confirm-text="确认取消"
      danger
      :loading="cancellingId !== null"
      @confirm="confirmCancel"
    >
      <div class="mt-4">
        <label class="mb-1.5 block text-sm font-medium" for="takeout-cancel-reason">取消原因</label>
        <input
          id="takeout-cancel-reason"
          v-model="cancelReason"
          type="text"
          maxlength="200"
          placeholder="如：顾客不要了 / 点错菜（2-200 字）"
          class="h-10 w-full rounded-md border px-3 text-sm outline-none focus-visible:border-ring"
          :disabled="cancellingId !== null"
          @keydown.enter.prevent="confirmCancel"
        />
      </div>
    </ConfirmDialog>
  </div>
</template>