<script setup lang="ts">
/**
 * 桌图总览：按区域分组桌卡（空闲 / 用餐中 / 待清台 = 无会话 / OPEN / SETTLED）。
 * 点空闲桌 → 开台弹窗；点用餐中 → 点单页；点待清台 → 收银角色进收款页（结账/清台/继续加菜），
 * 前厅服务员进点单页（页内可「继续加菜（重新开台）」后加菜，加完由收银线重新收款结账）。
 * 占用态由会话派生（D2），不落库；每 15 秒轮询刷新。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { Eye, RefreshCw, ScanLine } from "lucide-vue-next";
import {
  TABLE_OCCUPANCY_LABELS,
  TABLE_SESSION_ACTIVE_STATUSES,
  TABLE_SESSION_STATUS_LABELS,
  TABLE_SESSION_SOURCE_LABELS,
  type DiningTable,
  type TableOccupancyState,
  type TableSession,
} from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { elapsedMinutes } from "@/shared/utils/date";
import { usePosAccess, POS_OVERSIGHT_HINT } from "@/modules/auth/pos-access";
import { usePosStore } from "@/stores/pos.store";
import { storeApi } from "@/modules/store/api/store.api";
import { tableSessionApi } from "../api/session.api";
import OpenTableDialog from "../components/OpenTableDialog.vue";
import ScanOpenDialog from "../components/ScanOpenDialog.vue";
import ErrorState from "@/shared/feedback/ErrorState.vue";

const router = useRouter();
const queryClient = useQueryClient();
const { canFloor: canOpenTable, canCashier: canCheckout, oversightOnly } = usePosAccess();
const posStore = usePosStore();
const storeId = computed(() => posStore.storeId);

const tablesQuery = useQuery({
  queryKey: computed(() => ["dining-tables", storeId.value]),
  queryFn: () => storeApi.tables(storeId.value),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 30_000,
});

const sessionsQuery = useQuery({
  queryKey: computed(() => ["table-sessions", storeId.value, "ALL"]),
  queryFn: () => tableSessionApi.list({ storeId: storeId.value }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 15_000,
});

const now = ref(Date.now());
const timer = setInterval(() => {
  now.value = Date.now();
}, 30_000);
onUnmounted(() => clearInterval(timer));

const tables = computed<DiningTable[]>(() => tablesQuery.data.value ?? []);
const activeSessions = computed<TableSession[]>(() =>
  (sessionsQuery.data.value ?? []).filter((s) => TABLE_SESSION_ACTIVE_STATUSES.includes(s.status)),
);

/** tableId → 活跃会话（OPEN 优先，其次 SETTLED） */
const sessionByTable = computed(() => {
  const map = new Map<string, TableSession>();
  for (const session of activeSessions.value) {
    const existing = map.get(session.tableId);
    if (!existing || session.status === "OPEN") map.set(session.tableId, session);
  }
  return map;
});

interface TableCard {
  table: DiningTable;
  session: TableSession | null;
  state: TableOccupancyState;
}

const cards = computed<TableCard[]>(() =>
  tables.value.map((table) => {
    const session = sessionByTable.value.get(table.id) ?? null;
    const state: TableOccupancyState =
      !session ? "IDLE" : session.status === "OPEN" ? "OCCUPIED" : "TO_CLEAR";
    return { table, session, state };
  }),
);

const zones = computed(() => {
  const set = new Set<string>();
  for (const table of tables.value) set.add(table.zone?.trim() || "未分区");
  return Array.from(set);
});

const zoneFilter = ref<string>("全部");
// 切换门店或桌台区域被改名/删除后，旧筛选值会筛出空表且无任何提示：自动回到「全部」
watch(storeId, () => {
  zoneFilter.value = "全部";
});
watch(zones, (list) => {
  if (zoneFilter.value !== "全部" && !list.includes(zoneFilter.value)) {
    zoneFilter.value = "全部";
  }
});
const visibleZones = computed(() => {
  const filtered = zoneFilter.value === "全部" ? zones.value : [zoneFilter.value];
  return filtered
    .map((zone) => ({
      zone,
      cards: cards.value.filter((card) => (card.table.zone?.trim() || "未分区") === zone),
    }))
    .filter((group) => group.cards.length > 0);
});

const counts = computed(() => ({
  idle: cards.value.filter((c) => c.state === "IDLE").length,
  occupied: cards.value.filter((c) => c.state === "OCCUPIED").length,
  toClear: cards.value.filter((c) => c.state === "TO_CLEAR").length,
}));

const loading = computed(() => tablesQuery.isPending.value || sessionsQuery.isPending.value);
const hasError = computed(() => tablesQuery.isError.value || sessionsQuery.isError.value);

// ---------- 交互 ----------
const openDialog = ref(false);
const selectedTable = ref<DiningTable | null>(null);
const scanOpenDialog = ref(false);

function openByScan() {
  if (!storeId.value) {
    toast.warning("请先在右上角选择门店");
    return;
  }
  scanOpenDialog.value = true;
}

async function onScanDone(session: TableSession) {
  await queryClient.invalidateQueries({ queryKey: ["table-sessions"] });
  await router.push({ name: "session-order", params: { id: session.id } });
}

function onTableClick(card: TableCard) {
  // 总部账号（超管/财务）在收银台只做监管查看：一点就说明原因，不弹开台框、不进点单页，
  // 避免走到提交时才被后端 403 打回。
  if (oversightOnly.value) {
    toast.info(POS_OVERSIGHT_HINT);
    return;
  }
  if (!card.session) {
    if (card.table.status === "DISABLED") {
      toast.warning(`桌台「${card.table.name}」已停用，请先在管理后台启用后再开台`);
      return;
    }
    selectedTable.value = card.table;
    openDialog.value = true;
    return;
  }
  if (card.session.status === "OPEN") {
    void router.push({ name: "session-order", params: { id: card.session.id } });
    return;
  }
  if (card.session.status === "SETTLED") {
    if (canCheckout.value) {
      void router.push({ name: "session-checkout", params: { id: card.session.id } });
      return;
    }
    if (canOpenTable.value) {
      // 前厅服务员：进点单页，页内可「继续加菜（重新开台）」或查看账单
      void router.push({ name: "session-order", params: { id: card.session.id } });
      return;
    }
    toast.warning("该桌已结账待清台，请联系店长或经理清台释放桌台");
  }
}

async function onSessionCreated(session: TableSession) {
  await queryClient.invalidateQueries({ queryKey: ["table-sessions"] });
  await router.push({ name: "session-order", params: { id: session.id } });
}

function refresh() {
  void tablesQuery.refetch();
  void sessionsQuery.refetch();
}

const stateClass: Record<TableOccupancyState, string> = {
  IDLE: "border-border bg-card hover:border-primary/50",
  OCCUPIED: "border-primary/40 bg-primary/[0.04] hover:border-primary",
  TO_CLEAR: "border-amber-300 bg-amber-50/70 hover:border-amber-500",
};

const badgeClass: Record<TableOccupancyState, string> = {
  IDLE: "bg-muted text-muted-foreground",
  OCCUPIED: "bg-primary text-primary-foreground",
  TO_CLEAR: "bg-amber-500 text-white",
};
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between border-b bg-card px-5 py-3">
      <div>
        <h1 class="text-lg font-semibold">桌台总览</h1>
        <p class="text-xs text-muted-foreground">
          空闲 {{ counts.idle }} · 用餐中 {{ counts.occupied }} · 待清台 {{ counts.toClear }}
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button
          v-if="canOpenTable"
          class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
          title="扫桌台二维码开台"
          @click="openByScan"
        >
          <ScanLine class="size-3.5" />
          扫码开台
        </button>
        <button class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted" @click="refresh">
          <RefreshCw class="size-3.5" />
          刷新
        </button>
      </div>
    </header>

    <!-- 总部账号监管查看：说明为什么这里只能看，不做无声置灰 -->
    <div
      v-if="oversightOnly"
      class="flex shrink-0 items-start gap-2 border-b border-sky-300/70 bg-sky-50 px-5 py-2 text-xs leading-relaxed text-sky-900"
    >
      <Eye class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ POS_OVERSIGHT_HINT }}</span>
    </div>

    <!-- 区域筛选 -->
    <div v-if="zones.length > 0" class="flex shrink-0 flex-wrap gap-2 border-b bg-card px-5 py-2.5">
      <button
        v-for="zone in ['全部', ...zones]"
        :key="zone"
        class="rounded-full border px-4 py-1.5 text-sm transition-colors"
        :class="zoneFilter === zone ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'"
        @click="zoneFilter = zone"
      >
        {{ zone }}
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-5">
      <p v-if="!storeId" class="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
        请先在右上角选择门店
      </p>
      <p v-else-if="loading" class="p-16 text-center text-sm text-muted-foreground">加载桌台…</p>
      <ErrorState
        v-else-if="hasError"
        card
        message="桌台/会话加载失败"
        hint="请检查网络或稍后重试"
        @retry="refresh"
      />
      <p v-else-if="cards.length === 0" class="rounded-xl border bg-card p-12 text-center text-sm text-muted-foreground">
        本店暂无桌台档案，请先在管理后台配置桌台
      </p>

      <div v-else class="space-y-6">
        <section v-for="group in visibleZones" :key="group.zone">
          <h2 class="mb-3 text-sm font-semibold text-muted-foreground">{{ group.zone }}</h2>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
            <button
              v-for="card in group.cards"
              :key="card.table.id"
              class="flex min-h-[148px] flex-col justify-between rounded-xl border p-4 text-left shadow-xs transition-all active:scale-[0.99]"
              :class="[
                stateClass[card.state],
                card.table.status === 'DISABLED' ? 'opacity-50' : '',
              ]"
              @click="onTableClick(card)"
            >
              <div class="flex w-full items-start justify-between gap-2">
                <div>
                  <div class="text-lg font-semibold">{{ card.table.name }}</div>
                  <div class="text-xs text-muted-foreground">{{ card.table.capacity }} 人桌</div>
                </div>
                <span class="rounded-full px-2 py-0.5 text-[11px] font-medium" :class="badgeClass[card.state]">
                  {{ TABLE_OCCUPANCY_LABELS[card.state] }}
                </span>
              </div>

              <div v-if="card.session" class="mt-3 w-full space-y-1 text-xs">
                <div class="flex items-center justify-between">
                  <span class="text-muted-foreground">
                    {{ card.session.partySize }} 人 · {{ card.session.openedByName }}
                  </span>
                  <span class="text-muted-foreground">
                    {{ elapsedMinutes(card.session.openedAt, now) }} 分钟
                  </span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-muted-foreground">
                    {{ card.session.orderCount }} 单 ·
                    {{ card.session.status === "OPEN" ? "已点单" : TABLE_SESSION_STATUS_LABELS[card.session.status] }}
                  </span>
                  <span class="font-semibold tabular-nums">{{ formatMoney(card.session.totalAmount) }}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[11px] text-muted-foreground">
                    {{ TABLE_SESSION_SOURCE_LABELS[card.session.source] }}
                  </span>
                  <span
                    v-if="card.session.unpaidCount > 0"
                    class="font-medium text-destructive tabular-nums"
                  >
                    未收 {{ formatMoney(card.session.unpaidAmount) }}
                  </span>
                  <span v-else class="text-emerald-600">已收清</span>
                </div>
              </div>
              <div v-else class="mt-3 w-full text-xs text-muted-foreground">点击开台</div>
            </button>
          </div>
        </section>
      </div>
    </div>

    <OpenTableDialog v-model:open="openDialog" :table="selectedTable" @created="onSessionCreated" />
    <ScanOpenDialog v-model:open="scanOpenDialog" :store-id="storeId" @done="onScanDone" />
  </div>
</template>
