<script setup lang="ts">
/**
 * 点单页（会话详情）：
 * 本店在售商品（分类/搜索/规格口味/称重）→ 落单挂当前会话（后厨单按门店「出单时机」：默认落单即出厨单；
 * ON_PAY 门店收款后才出后厨单 + 结账单）；
 * 本会话订单按单展示快照与状态：未收款单可整单取消或行级退菜（划菜）；已收款单收银线可售后退菜/整单退款；
 * 已结账待清台（SETTLED）桌可「继续加菜（重新开台）」后继续点单（加完需重新收款结账）；
 * 支持换桌/改人数、并台、进入收款页。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { ChevronLeft, Eye, GitMerge, RefreshCw, Search, Users } from "lucide-vue-next";
import {
  resolveTopCategoryId,
  topLevelCategories,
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
import { usePosAccess, POS_CASHIER_DENIED_HINT, POS_OVERSIGHT_HINT } from "@/modules/auth/pos-access";
import { usePosStore } from "@/stores/pos.store";
import { storeApi } from "@/modules/store/api/store.api";
import { tableSessionApi } from "@/modules/session/api/session.api";
import { orderApi } from "../api/order.api";
import { createCartLine, toCreateOrderItems, type CartLine } from "../cart";
import { loadCart, saveCart } from "../cart-storage";
import OrderCart from "../components/OrderCart.vue";
import SessionOrderList from "../components/SessionOrderList.vue";
import ProductConfigDialog from "../components/ProductConfigDialog.vue";
import SessionEditDialog from "../components/SessionEditDialog.vue";
import MergeTableDialog from "../components/MergeTableDialog.vue";
import ItemOpDialog from "../components/ItemOpDialog.vue";
import FundAdjustDialog from "../components/FundAdjustDialog.vue";
import WeightEntryDialog from "../components/WeightEntryDialog.vue";
import { useOrderItemOps } from "../order-item-ops";
import { useOrderWeightEntry } from "../order-weight";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import ErrorState from "@/shared/feedback/ErrorState.vue";

const route = useRoute();
const router = useRouter();
const queryClient = useQueryClient();
const posStore = usePosStore();
const sessionId = computed(() => String(route.params.id ?? ""));
/**
 * 收银写 = 店长/经理；前厅写（沽清/恢复在售、退菜）= 门店管理层 + 员工。
 * 总部账号（超管/财务）两者都没有：本页对其只读，点菜/收款都给出原因而不是无声置灰。
 */
const {
  canCashier: canCheckout,
  canFloor: canManageSoldOut,
  oversightOnly,
} = usePosAccess();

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

/** 门店级出单时机（设置页可切）：决定落单按钮文案与落单后是否立即出后厨单 */
const storesQuery = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const kitchenPrintTiming = computed(
  () => storesQuery.data.value?.find((s) => s.id === storeId.value)?.kitchenPrintTiming ?? "ON_ORDER",
);
const sessionLocked = computed(() => Boolean(session.value) && session.value!.status !== "OPEN");
/** 已清台/已放弃会话只保留账单查看，不再展示收款入口；待清台明确指向「结账 / 清台」页 */
const showCheckoutAction = computed(() => {
  const status = session.value?.status;
  return status === "OPEN" || status === "SETTLED";
});
const checkoutActionLabel = computed(() =>
  session.value?.status === "SETTLED" ? "结账 / 清台" : "去收款",
);

/** 结账后加菜：待清台（SETTLED）→ 用餐中（OPEN），加完须重新收款结账；后端写操作日志 TABLE_REOPEN */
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
  } catch {
    // 请求层已提示（已清台 409 等）
  } finally {
    reopening.value = false;
  }
}

/** 退菜（未收款划菜 / 已收款售后退菜）与整单退款：点单页与收款页共用同一套交互状态 */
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
  compMode,
  confirmFund,
} = useOrderItemOps(sessionId);

/** 称重菜录入金额：前厅/收银写权限都可对未收款未上菜称重行录入 */
const {
  weightOpen,
  weightOrder,
  weightItem,
  weightSubmitting,
  askWeight,
  confirmWeight,
} = useOrderWeightEntry(sessionId);
const canWeigh = computed(() => canManageSoldOut.value || canCheckout.value);

/**
 * 拉取全店在售 + 已沽清商品（沽清仍属「在卖」状态，收银台要能一键恢复）。
 * 后端 pageSize 上限 100，只取首页会漏掉后面的商品、搜索也只覆盖首页。
 * 这里按状态分页拉全量（有限并发 + 1000 条上限），分类/关键词在本地全量上过滤。
 */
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
  // 管理端/其他收银台随时可能沽清或恢复在售：后台 30s 刷新在售清单（落单时后端仍以实时状态校验为准）
  refetchInterval: 30_000,
});
const products = computed<StoreGoods[]>(() => storeGoodsQuery.data.value ?? []);
const onSaleProducts = computed(() => products.value.filter((item) => item.status === "ON_SALE"));
const soldOutProducts = computed(() => products.value.filter((item) => item.status === "SOLD_OUT"));

/**
 * 分类口径与 web 管理端、顾客点餐端同源：categories 邻接树 + goods.categoryId。
 * 多级分类按顶级祖先聚合到侧栏（父分类导航），子分类的菜自动归入对应父分类。
 */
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
/** 仅在分类树已加载且确有未归类商品时显示「未分类」，避免加载中闪现 */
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

// ---------- 购物车 ----------
// 按桌台会话做会话级持久化（sessionStorage）：误刷新 / 渲染进程崩溃被主进程重载后，已选未落单的菜不丢
const cart = ref<CartLine[]>(loadCart(sessionId.value));
watch(
  cart,
  (lines) => {
    saveCart(sessionId.value, lines);
  },
  { deep: true },
);
// 同一路由组件切换到另一桌台时，载入那一桌自己的购物车（各桌互不串）
watch(sessionId, (id) => {
  cart.value = loadCart(id);
});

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
  // 总部账号（超管/财务）在收银台只做监管查看：点菜直接说明原因，不进入加菜流程
  if (oversightOnly.value) {
    toast.info(POS_OVERSIGHT_HINT);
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
/**
 * 落单幂等键：同一份「提交意图」（桌台会话 + 明细 + 备注）在弱网重试时复用同一个 clientRequestId，
 * 后端按 (门店, clientRequestId) 去重——第一次其实已成功但响应丢失时，重试返回原单而不是再落一单。
 * 提交成功或购物车/备注变化后即换新键；不依赖它防连点（submitting 仍兜住界面连点）。
 */
let submitIntent: { sig: string; key: string } | null = null;
function resolveRequestKey(sig: string): string {
  if (!submitIntent || submitIntent.sig !== sig) {
    const raw =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const key = `pos:${raw}`;
    submitIntent = { sig, key };
  }
  return submitIntent.key;
}

async function submitOrder(remark: string) {
  const current = session.value;
  if (!current || cart.value.length === 0 || submitting.value) return;
  if (current.status !== "OPEN") {
    toast.warning("本桌已结账，请先点「继续加菜（重新开台）」再落单");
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
      storeId: current.storeId,
      tableSessionId: current.id,
      tableNo: current.tableName,
      dineType: "DINE_IN" as const,
      items,
      ...(remark.trim() ? { remark: remark.trim() } : {}),
    };
    const order = await orderApi.create({ ...payload, clientRequestId: resolveRequestKey(JSON.stringify(payload)) });
    submitIntent = null;
    toast.success(
      kitchenPrintTiming.value === "ON_ORDER"
        ? `已落单 ${order.orderNo}，后厨单已交打印`
        : `已落单 ${order.orderNo}（收款后出后厨单）`,
    );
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

// ---------- 沽清 / 恢复在售（卖完由店员手工置，高频一键可达） ----------
const soldOutPendingId = ref<string | null>(null);

async function setSoldOut(item: StoreGoods, status: "SOLD_OUT" | "ON_SALE") {
  const currentStoreId = storeId.value;
  if (!currentStoreId || soldOutPendingId.value) return;
  soldOutPendingId.value = item.id;
  try {
    await storeApi.updateStoreGoods(currentStoreId, item.id, { status });
    const name = item.goods?.name ?? "商品";
    toast.success(status === "SOLD_OUT" ? `「${name}」已沽清` : `「${name}」已恢复在售`);
    await queryClient.invalidateQueries({ queryKey: ["pos-store-goods", currentStoreId] });
  } catch {
    // 请求层已提示（含后端 message 原样透出，不二次包装）
  } finally {
    soldOutPendingId.value = null;
  }
}

// ---------- 整单取消（原因留痕 + 已出厨单须经理复核；行级退菜走 ItemOpDialog / order-item-ops） ----------
const cancelOpen = ref(false);
const cancelTarget = ref<Order | null>(null);
const cancellingId = ref<string | null>(null);
const cancelReason = ref("");
const cancelEmployeeNo = ref("");
const cancelPin = ref("");

function askCancel(order: Order) {
  if ((order.items ?? []).some((item) => item.servedAt)) {
    toast.warning("订单已有上菜，不能整单取消；请先收款，再走售后退菜/退款");
    return;
  }
  cancelTarget.value = order;
  cancelReason.value = "";
  cancelEmployeeNo.value = "";
  cancelPin.value = "";
  cancelOpen.value = true;
}

async function confirmCancel() {
  const order = cancelTarget.value;
  if (!order) return;
  const reason = cancelReason.value.trim();
  if (reason.length < 2) {
    toast.warning("请填写取消原因（至少 2 个字）");
    return;
  }
  const no = cancelEmployeeNo.value.trim();
  const p = cancelPin.value.trim();
  if (!/^\d{11}$/.test(no)) {
    toast.warning("请输入复核经理 11 位工号");
    return;
  }
  if (!/^\d{4,6}$/.test(p)) {
    toast.warning("请输入复核经理 4-6 位资金 PIN");
    return;
  }
  cancellingId.value = order.id;
  try {
    await orderApi.updateStatus(order.id, {
      status: "CANCELLED",
      reason,
      approver: { employeeNo: no, pin: p },
    });
    toast.success(`订单 ${order.orderNo} 已取消（复核人已留痕）`);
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
        <template v-if="canManageSoldOut">
          <button class="flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm hover:bg-muted" @click="editOpen = true">
            <Users class="size-4" />
            换桌/改人数
          </button>
          <button class="flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm hover:bg-muted" @click="mergeOpen = true">
            <GitMerge class="size-4" />
            并台
          </button>
        </template>
        <button
          v-if="showCheckoutAction"
          class="flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          :disabled="!canCheckout"
          :title="canCheckout ? '' : oversightOnly ? POS_OVERSIGHT_HINT : POS_CASHIER_DENIED_HINT"
          @click="goCheckout"
        >
          {{ checkoutActionLabel }}
        </button>
      </div>
    </header>

    <!-- 总部账号监管查看：本页只读，说明原因（不做无声置灰） -->
    <div
      v-if="oversightOnly"
      class="flex shrink-0 items-start gap-2 border-b border-sky-300/70 bg-sky-50 px-4 py-2 text-xs leading-relaxed text-sky-900"
    >
      <Eye class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ POS_OVERSIGHT_HINT }}</span>
    </div>

    <!-- 结账后加菜入口：待清台桌可重新开台，加完按正常流程重新收款结账 -->
    <div
      v-if="session?.status === 'SETTLED'"
      class="flex shrink-0 items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900"
    >
      <span>
        本桌已结账（待清台）。顾客临时加菜？点右侧「继续加菜」重新开台后即可继续点单，加完需重新收款、结账（会留下重新开台记录）。
      </span>
      <button
        v-if="canManageSoldOut"
        class="shrink-0 rounded-md bg-amber-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-600 disabled:opacity-50"
        :disabled="reopening"
        @click="reopenForAdd"
      >
        {{ reopening ? "重新开台中…" : "继续加菜（重新开台）" }}
      </button>
    </div>
    <div
      v-else-if="session && session.status !== 'OPEN'"
      class="shrink-0 border-b bg-muted px-4 py-2 text-xs text-muted-foreground"
    >
      会话当前「{{ TABLE_SESSION_STATUS_LABELS[session.status] }}」，不可继续点单
    </div>

    <div v-if="sessionQuery.isError.value" class="flex flex-1 flex-col items-center justify-center gap-2">
      <p class="text-sm text-destructive">会话加载失败</p>
      <button class="rounded-md border px-4 py-1.5 text-sm" @click="sessionQuery.refetch()">重试</button>
    </div>

    <div v-else class="flex min-h-0 flex-1">
      <!-- 商品分类 -->
      <aside class="flex w-24 shrink-0 flex-col gap-1 overflow-y-auto border-r bg-card p-2">
        <button
          v-for="category in categoryTabs"
          :key="category.id"
          class="rounded-lg px-2 py-3 text-sm transition-colors"
          :class="activeCategory === category.id ? 'bg-primary text-primary-foreground font-medium' : 'hover:bg-muted'"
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
          <ErrorState
            v-else-if="storeGoodsQuery.isError.value"
            class="py-16"
            :message="storeGoodsQuery.error.value instanceof Error ? storeGoodsQuery.error.value.message : '在售商品加载失败'"
            @retry="storeGoodsQuery.refetch()"
          />
          <p v-else-if="visibleProducts.length === 0 && visibleSoldOut.length === 0" class="py-16 text-center text-sm text-muted-foreground">
            {{ keyword.trim() || activeCategory !== "all" ? "没有匹配的商品" : "本店暂无在售商品" }}
          </p>
          <template v-else>
            <div v-if="visibleProducts.length > 0" class="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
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
                <div class="flex items-end justify-between gap-2">
                  <span class="text-lg font-semibold text-primary tabular-nums">
                    {{ formatMoney(item.price) }}
                  </span>
                  <button
                    v-if="canManageSoldOut"
                    class="shrink-0 rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    :disabled="soldOutPendingId !== null"
                    title="今日卖完，置为沽清（顾客端立即显示售罄）"
                    @click.stop="setSoldOut(item, 'SOLD_OUT')"
                  >
                    沽清
                  </button>
                </div>
              </button>
            </div>

            <!-- 已沽清分组：卖完立刻可撤可还，恢复在售是收银高频动作 -->
            <div v-if="visibleSoldOut.length > 0" class="mt-4">
              <div class="mb-2 flex items-center gap-2">
                <span class="text-xs font-medium text-muted-foreground">已沽清（{{ visibleSoldOut.length }}）</span>
              </div>
              <div class="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
                <div
                  v-for="item in visibleSoldOut"
                  :key="item.id"
                  class="flex min-h-[72px] items-center justify-between gap-2 rounded-xl border border-dashed bg-muted/40 p-3"
                >
                  <div class="min-w-0">
                    <p class="truncate text-sm text-muted-foreground">{{ item.goods?.name ?? "未知商品" }}</p>
                    <p class="mt-0.5 text-xs text-muted-foreground">今日已沽清</p>
                  </div>
                  <button
                    v-if="canManageSoldOut"
                    class="shrink-0 rounded-md border px-2 py-1 text-xs transition-colors hover:bg-muted disabled:opacity-50"
                    :disabled="soldOutPendingId !== null"
                    title="补货后恢复在售"
                    @click="setSoldOut(item, 'ON_SALE')"
                  >
                    恢复在售
                  </button>
                </div>
              </div>
            </div>
          </template>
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
        <SessionOrderList
          :orders="orders"
          :cancelling-id="cancellingId"
          :can-void="canManageSoldOut"
          :can-adjust="canCheckout"
          :can-weigh="canWeigh"
          @cancel="askCancel"
          @void-item="askVoid"
          @return-item="askReturn"
          @weigh-item="askWeight"
          @refund="askRefund"
        />
        <OrderCart
          :lines="cart"
          :submitting="submitting"
          :table-name="session?.tableName ?? ''"
          :print-timing="kitchenPrintTiming"
          :locked="sessionLocked"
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
      v-model:open="cancelOpen"
      title="取消订单"
      :description="`确认取消订单 ${cancelTarget?.orderNo ?? ''}？取消后该单商品不再制作与收款，不可恢复。`"
      confirm-text="确认取消"
      danger
      :loading="cancellingId !== null"
      @confirm="confirmCancel"
    >
      <div class="mt-4 space-y-3">
        <div class="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
          整单取消需双人确认：已出厨单的订单须由复核经理输入本人 11 位工号与 4-6 位资金
          PIN（与登录密码不同）；已有上菜的订单不可整单取消，只能先收款再走售后退菜/退款。
        </div>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium">复核人工号</span>
            <input
              id="cancel-approver-no"
              v-model="cancelEmployeeNo"
              type="text"
              inputmode="numeric"
              maxlength="11"
              autocomplete="off"
              placeholder="经理 11 位工号"
              class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
              :disabled="cancellingId !== null"
            />
          </label>
          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium">复核人资金 PIN</span>
            <input
              id="cancel-approver-pin"
              v-model="cancelPin"
              type="password"
              inputmode="numeric"
              maxlength="6"
              autocomplete="off"
              placeholder="4-6 位数字"
              class="h-10 w-full rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:border-ring"
              :disabled="cancellingId !== null"
            />
          </label>
        </div>
        <div>
          <label class="mb-1.5 block text-sm font-medium" for="cancel-reason">取消原因</label>
          <input
            id="cancel-reason"
            v-model="cancelReason"
            type="text"
            maxlength="200"
            placeholder="如：顾客退菜 / 点错单（2-200 字）"
            class="h-10 w-full rounded-md border px-3 text-sm outline-none focus-visible:border-ring"
            :disabled="cancellingId !== null"
            @keydown.enter.prevent="confirmCancel"
          />
        </div>
      </div>
    </ConfirmDialog>
  </div>
</template>
