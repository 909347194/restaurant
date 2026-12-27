<script setup lang="ts">
/**
 * 收银台主布局（前厅操作台）：
 * - 左侧导航由路由表过滤派生（权限码优先、职能线角色兜底，与后端 requirePermission 同源）；
 * - 顶部：门店切换、打印桥/打印机状态预警、时间、窗口控制；
 * - 空闲 10 分钟自动锁屏（现金安全）；锁屏时页面内容不渲染。
 */
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { BarChart3, Clock, LayoutGrid, Lock, LogOut, Minus, Printer, ReceiptText, Settings, ShoppingBag, Square, X } from "lucide-vue-next";
import { desktop } from "@/shared/bridge";
import { storeApi } from "@/modules/store/api/store.api";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { usePosStore } from "@/stores/pos.store";
import { useSettlementLockStore } from "@/stores/settlement-lock.store";
import { posChildrenRoutes } from "@/router/routes";
import { session } from "@/api/session";
import { playNewOrderChime, subscribeStoreRealtime } from "@/api/realtime";
import type {
  ConsumerOrderCreatedEventPayload,
  SettlementLockChangedEventPayload,
} from "@restaurant/shared";
import LockScreen from "@/modules/auth/components/LockScreen.vue";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import type { BridgeStatus } from "@ipc/ipc";

const IDLE_LIMIT_MS = 10 * 60 * 1000;

const authStore = useAuthStore();
const posStore = usePosStore();
const settlementLock = useSettlementLockStore();
const queryClient = useQueryClient();
const router = useRouter();
const route = useRoute();

const NAV_ICONS: Record<string, unknown> = {
  dashboard: BarChart3,
  tables: LayoutGrid,
  takeout: ShoppingBag,
  orders: ReceiptText,
  shift: Clock,
  settings: Settings,
};

const navItems = computed(() =>
  posChildrenRoutes
    .filter((r) => {
      if (!r.meta?.title || r.meta.hidden) return false;
      // 功能权限码优先；无权限码的页面（桌台/设置）退回职能线角色判定
      if (r.meta.permissions) return authStore.hasPermission(r.meta.permissions);
      return authStore.hasAnyRole(r.meta.roles);
    })
    .map((r) => ({
      name: String(r.name),
      title: String(r.meta?.title),
      icon: NAV_ICONS[String(r.name)] ?? LayoutGrid,
    })),
);

// ---------- 门店 ----------
const { data: stores } = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const storeList = computed(() => stores.value ?? []);
watch(
  [storeList, () => authStore.user?.storeId],
  () => {
    // 未登录/已登出（user 为空）时不动门店记忆：退出登录已清空 pos_store_id，
    // 若此时还拿旧缓存/空身份去 ensure 会把上一个账号的门店又写回 localStorage
    if (!authStore.user) return;
    posStore.ensureStoreId(
      storeList.value.map((s) => s.id),
      authStore.user.storeId ?? null,
    );
  },
  { immediate: true },
);
const currentStore = computed(() => storeList.value.find((s) => s.id === posStore.storeId));

// 打印桥跟随当前收银门店：超管/多店账号切店后重新注册到新店，避免给旧店出票或新店任务没人拉取
watch(
  [() => authStore.user?.id ?? null, () => posStore.storeId],
  ([userId, storeId]) => {
    void desktop.bridge.setStore(userId && storeId ? storeId : null).catch(() => undefined);
  },
  { immediate: true },
);

// ---------- 切店确认 + 留痕（多店账号才出现 select；本地不立即切，先确认并让服务端审计两端门店） ----------
const switchOpen = ref(false);
const pendingStoreId = ref("");
const switchSaving = ref(false);
const pendingStoreName = computed(() => storeList.value.find((s) => s.id === pendingStoreId.value)?.name ?? "该门店");

function onStoreChange(event: Event): void {
  const target = (event.target as HTMLSelectElement).value;
  // 无论确认与否，先把 select 复位到当前门店，避免弹窗期间 UI 显示与实际归属不一致
  (event.target as HTMLSelectElement).value = posStore.storeId;
  if (!target || target === posStore.storeId) return;
  pendingStoreId.value = target;
  switchOpen.value = true;
}

async function confirmSwitchStore(): Promise<void> {
  if (switchSaving.value || !pendingStoreId.value) return;
  switchSaving.value = true;
  try {
    await storeApi.recordStoreSwitch(posStore.storeId || null, pendingStoreId.value);
    posStore.setStoreId(pendingStoreId.value);
    toast.success(`已切换到 ${pendingStoreName.value}，当前门店数据已更新`);
    switchOpen.value = false;
  } catch {
    // 请求层已提示；保留原门店，不切换
  } finally {
    switchSaving.value = false;
  }
}

// ---------- 打印桥状态 ----------
const bridgeStatus = ref<BridgeStatus | null>(null);
let unsubscribeBridge: (() => void) | null = null;

const bridgeInfo = computed<{ label: string; tone: "success" | "warning" | "danger" | "muted" }>(() => {
  const s = bridgeStatus.value;
  if (!s) return { label: "打印桥启动中", tone: "muted" };
  if (!s.configured) return { label: "打印桥未绑定打印机", tone: "muted" };
  if (!s.authenticated || s.socketState === "UNAUTHORIZED") {
    return { label: "打印桥等待登录", tone: "warning" };
  }
  if (s.printers.some((p) => p.paperOut)) return { label: "打印机缺纸", tone: "warning" };
  if (s.printers.some((p) => p.error)) return { label: "打印机异常", tone: "danger" };
  if (s.socketState === "CONNECTED" && s.printers.every((p) => p.online)) {
    return { label: "打印桥在线", tone: "success" };
  }
  if (s.socketState === "CONNECTED") return { label: "打印机离线", tone: "danger" };
  return { label: "云端未连接", tone: "warning" };
});

const bridgeToneClass = computed(() => {
  switch (bridgeInfo.value.tone) {
    case "success":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "warning":
      return "bg-amber-50 text-amber-700 border-amber-200";
    case "danger":
      return "bg-red-50 text-red-700 border-red-200";
    default:
      return "bg-muted text-muted-foreground";
  }
});

// ---------- 时钟 ----------
const now = ref(new Date());
let clockTimer: ReturnType<typeof setInterval> | null = null;

// ---------- 空闲锁屏 ----------
const locked = ref(false);
let lastActivity = Date.now();
let idleTimer: ReturnType<typeof setInterval> | null = null;

function markActivity(): void {
  lastActivity = Date.now();
}

function lock(): void {
  locked.value = true;
}

function onUnlocked(): void {
  locked.value = false;
  lastActivity = Date.now();
  // 解锁瞬间强制刷新一次权限：改权限常在锁屏期间由总部完成，回来即生效
  void refreshPermissions(true);
}

// ---------- 门店实时事件：扫码新单 + 日结锁定/反结 ----------
let unsubscribeStoreRealtime: (() => void) | null = null;

function onConsumerOrderCreated(payload: ConsumerOrderCreatedEventPayload): void {
  if (payload.storeId !== posStore.storeId) return;
  const table = payload.tableName ? `${payload.tableName} 桌` : "桌台";
  const amount = Math.round(payload.totalAmount * 100) / 100;
  toast.success("顾客扫码新单", {
    description: `${table} · ${payload.itemCount} 件 · ¥${amount.toFixed(2)} · 请及时查看并收款`,
    duration: 6000,
  });
  playNewOrderChime();
  void queryClient.invalidateQueries({ queryKey: ["table-sessions"] });
  void queryClient.invalidateQueries({ queryKey: ["table-session"] });
  void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
}

function onSettlementLockChanged(payload: SettlementLockChangedEventPayload): void {
  if (payload.storeId !== posStore.storeId) return;
  const changed = settlementLock.applyEvent(payload);
  if (!changed) return;
  if (payload.status === "LOCKED") {
    toast.error("本店今日已日结锁定", {
      description: "收款与售后调整已暂停；如需继续请先由店长/总部反结",
      duration: 8000,
    });
  } else {
    toast.success("本店今日已反结，可恢复收款与售后调整");
  }
}

watch(
  [() => session.accessToken.value, () => posStore.storeId],
  ([token, storeId]) => {
    unsubscribeStoreRealtime?.();
    unsubscribeStoreRealtime = null;
    if (!token) {
      settlementLock.reset();
      return;
    }
    unsubscribeStoreRealtime = subscribeStoreRealtime(
      token,
      { onConsumerOrderCreated, onSettlementLockChanged },
      storeId || undefined,
    );
  },
  { immediate: true },
);

// 初始 / 切店后拉取本店今日锁定态；后端 409 兜底跨日单与广播延迟
watch(
  [() => posStore.storeId, () => session.accessToken.value],
  ([storeId, token]) => {
    if (!token || !storeId) {
      settlementLock.reset();
      return;
    }
    settlementLock.reset();
    void settlementLock.refresh(storeId);
  },
  { immediate: true },
);

const activityEvents = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

// ---------- 权限实时生效：2 分钟兜底轮询 + 窗口重新可见/解锁触发（30 秒节流） ----------
let permissionTimer: ReturnType<typeof setInterval> | null = null;
let lastPermissionCheck = 0;
const PERMISSION_CHECK_GAP_MS = 30_000;
const PERMISSION_POLL_MS = 120_000;

async function refreshPermissions(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastPermissionCheck < PERMISSION_CHECK_GAP_MS) return;
  lastPermissionCheck = now;
  const changed = await authStore.refreshPermissions();
  if (!changed) return;
  toast.info("权限配置已更新");
  // 当前页若已失去权限，退回桌台（桌台无功能权限码，登录即可进入）
  const currentPermissions = route.meta.permissions;
  if (currentPermissions && !authStore.hasPermission(currentPermissions)) {
    await router.replace({ name: "tables" });
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState === "visible") void refreshPermissions();
}

function onWindowFocus(): void {
  void refreshPermissions();
}

onMounted(async () => {
  clockTimer = setInterval(() => {
    now.value = new Date();
  }, 30_000);
  for (const evt of activityEvents) window.addEventListener(evt, markActivity, { passive: true });
  idleTimer = setInterval(() => {
    if (!locked.value && Date.now() - lastActivity >= IDLE_LIMIT_MS) lock();
  }, 15_000);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onWindowFocus);
  permissionTimer = setInterval(() => void refreshPermissions(), PERMISSION_POLL_MS);
  try {
    bridgeStatus.value = await desktop.bridge.status();
  } catch {
    bridgeStatus.value = null;
  }
  unsubscribeBridge = desktop.bridge.onStatus((status) => {
    bridgeStatus.value = status;
  });
});

onUnmounted(() => {
  unsubscribeStoreRealtime?.();
  unsubscribeStoreRealtime = null;
  if (clockTimer) clearInterval(clockTimer);
  if (idleTimer) clearInterval(idleTimer);
  if (permissionTimer) clearInterval(permissionTimer);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("focus", onWindowFocus);
  for (const evt of activityEvents) window.removeEventListener(evt, markActivity);
  unsubscribeBridge?.();
});

const timeText = computed(
  () =>
    `${now.value.getHours().toString().padStart(2, "0")}:${now.value.getMinutes().toString().padStart(2, "0")}`,
);

async function onLogout() {
  await authStore.logout();
  await router.replace({ name: "login" });
}

function goSettings() {
  void router.push({ name: "settings" });
}

/** 锁屏页「切换工号」：结束当前会话回登录页（换班高频动作，不必输完密码再退出） */
async function onSwitchAccount() {
  locked.value = false;
  await onLogout();
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden bg-muted/30">
    <!-- 顶部栏 -->
    <header class="flex h-14 shrink-0 items-center justify-between border-b bg-card px-4">
      <div class="flex items-center gap-4">
        <div class="flex items-center gap-2 font-semibold">
          <span class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <LayoutGrid class="size-4" />
          </span>
          <span class="text-base">餐饮收银台</span>
        </div>
        <select
          v-if="storeList.length > 1"
          :value="posStore.storeId"
          class="h-9 rounded-md border bg-background px-3 text-sm"
          @change="onStoreChange"
        >
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
        <span v-else class="text-sm text-muted-foreground">{{ currentStore?.name ?? "未选择门店" }}</span>
      </div>

      <div class="flex items-center gap-3">
        <button
          class="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium"
          :class="bridgeToneClass"
          title="打印桥状态（点击进入设置）"
          @click="goSettings"
        >
          <Printer class="size-3.5" />
          {{ bridgeInfo.label }}
          <span v-if="bridgeStatus?.pendingJobs" class="rounded-full bg-white/70 px-1.5">
            待打 {{ bridgeStatus.pendingJobs }}
          </span>
        </button>

        <span class="text-sm tabular-nums text-muted-foreground">{{ timeText }}</span>

        <span class="hidden text-sm text-muted-foreground lg:inline">
          {{ authStore.user?.name }}
        </span>

        <button class="rounded-md p-2 hover:bg-muted" title="锁屏" @click="lock">
          <Lock class="size-4" />
        </button>
        <button class="rounded-md p-2 hover:bg-muted" title="退出登录" @click="onLogout">
          <LogOut class="size-4" />
        </button>

        <div class="ml-1 flex items-center gap-0.5 border-l pl-2">
          <button class="rounded p-1.5 hover:bg-muted" title="最小化" @click="desktop.window.minimize()">
            <Minus class="size-4" />
          </button>
          <button class="rounded p-1.5 hover:bg-muted" title="最大化" @click="desktop.window.toggleMaximize()">
            <Square class="size-3.5" />
          </button>
          <button class="rounded p-1.5 hover:bg-red-50 hover:text-red-600" title="关闭到托盘" @click="desktop.window.close()">
            <X class="size-4" />
          </button>
        </div>
      </div>
    </header>

    <!-- 今日日结锁定常驻横幅：前厅所有页面可见，收款/售后入口同步前置拦截 -->
    <div
      v-if="settlementLock.isLockedFor(posStore.storeId)"
      class="flex shrink-0 items-center gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
      role="alert"
    >
      <Lock class="size-4 shrink-0" />
      <span class="font-semibold">{{ settlementLock.lockedHint }}</span>
    </div>

    <div class="flex min-h-0 flex-1">
      <!-- 侧边导航 -->
      <aside class="flex w-40 shrink-0 flex-col border-r bg-card">
        <nav class="flex flex-1 flex-col gap-1 p-2">
          <router-link
            v-for="item in navItems"
            :key="item.name"
            :to="{ name: item.name }"
            class="flex items-center gap-2.5 rounded-lg px-3 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted"
            active-class="bg-primary/10 !text-primary"
            :class="route.name === item.name ? 'bg-primary/10 !text-primary' : ''"
          >
            <component :is="item.icon" class="size-4.5" />
            {{ item.title }}
          </router-link>
        </nav>
        <div class="border-t p-3 text-xs text-muted-foreground">
          <div class="truncate font-medium text-foreground">{{ authStore.user?.name }}</div>
          <div class="truncate">{{ authStore.user?.employeeNo }}</div>
        </div>
      </aside>

      <!-- 主内容区：锁屏时整体不渲染，避免金额暴露 -->
      <main class="min-w-0 flex-1 overflow-hidden">
        <router-view v-if="!locked" />
      </main>
    </div>

    <LockScreen v-if="locked" @unlocked="onUnlocked" @switch-account="onSwitchAccount" />

    <ConfirmDialog
      v-model:open="switchOpen"
      title="确认切换门店？"
      :description="`将从「${currentStore?.name ?? '当前门店'}」切换到「${pendingStoreName}」。切换后桌台、订单、报表与打印均按新门店加载；本次切换会记入服务端操作日志。确认无误操作后继续。`"
      confirm-text="确认切换"
      :loading="switchSaving"
      @confirm="confirmSwitchStore"
    />
  </div>
</template>
