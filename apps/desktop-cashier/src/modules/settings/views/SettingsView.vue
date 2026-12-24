<script setup lang="ts">
/**
 * 设置页（门店营业设置 + 本机硬件配置）：
 * - 门店出单设置：门店级「出单时机」开关（落单即出后厨单 / 收款后出后厨单），店长/经理或超管可改，全店生效；
 * - 本机打印机绑定：云端打印设备编码 ↔ 本机物理连接（网口/USB/串口、纸宽、机型、编码）；
 * - 打印桥状态：登录会话、云端连接、门店、各打印机在线/缺纸/开盖、待打与今日打印；
 * - 本机测试打印（不依赖云端，装机验收 GB18030 中文与切刀）、开机自启、自动更新；
 * - 本机打印历史（主进程落盘，含发出前失败/结果未知原因），补打与确认在管理后台操作。
 */
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { Plus, RefreshCw, Trash2 } from "lucide-vue-next";
import {
  CONSUMER_TEMPLATE_LABELS,
  CONSUMER_THEME_PRESET_LABELS,
  DEFAULT_KDS_CONFIG,
  KDS_ROTATE_ORDERS,
  KDS_ROTATE_ORDER_HINTS,
  KDS_ROTATE_ORDER_LABELS,
  KDS_ROTATE_SECONDS_MAX,
  KDS_ROTATE_SECONDS_MIN,
  KDS_ROTATE_SECONDS_PRESETS,
  KITCHEN_PRINT_TIMINGS,
  KITCHEN_PRINT_TIMING_HINTS,
  KITCHEN_PRINT_TIMING_LABELS,
  PERMISSIONS,
  POS_ACCESS_PERMISSION,
  type KdsConfig,
  type KdsRotateOrder,
  type KitchenPrintTiming,
  type PrintPrinter,
} from "@restaurant/shared";
import {
  DEFAULT_BRIDGE_CONFIG,
  type BridgeConfigInput,
  type BridgeSocketState,
  type BridgeStatus,
  type PrinterRuntimeStatus,
} from "@ipc/ipc";
import {
  DEFAULT_PRINT_ENCODING,
  PRINTER_PAPER_WIDTHS,
  PRINTER_TRANSPORTS,
  PRINTER_TRANSPORT_LABELS,
  type PrinterTransport,
} from "@ipc/print-options";
import {
  PRINT_ACK_RESULT_LABELS,
  PRINT_PRINTER_KIND_LABELS,
  type PrintAckResult,
  type PrintPrinterKind,
} from "@ipc/print-contract";
import { desktop, isDesktop } from "@/shared/bridge";
import { formatDateTime } from "@/shared/utils/date";
import { appendLocalAudit, clearLocalAudit, listLocalAudit } from "@/shared/utils/local-audit";
import type { LocalAuditEntry } from "@ipc/ipc";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { usePosStore } from "@/stores/pos.store";
import { storeApi } from "@/modules/store/api/store.api";
import { printApi } from "@/modules/print/api/print.api";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const PROFILE_OPTIONS = [
  { id: "", label: "按纸宽自动（通用 ESC/POS）" },
  { id: "generic-escpos", label: "通用 ESC/POS（80mm）" },
  { id: "generic-escpos-58", label: "通用 ESC/POS（58mm）" },
  { id: "epson-tm-t88", label: "Epson TM-T88" },
  { id: "epson-tm-t20", label: "Epson TM-T20" },
  { id: "epson-tm-m30", label: "Epson TM-m30" },
  { id: "star-tsp650", label: "Star TSP650" },
  { id: "star-mc-print3", label: "Star mC-Print3" },
  { id: "star-tsp100", label: "Star TSP100" },
];

const SOCKET_STATE_LABELS: Readonly<Record<BridgeSocketState, string>> = {
  DISCONNECTED: "未连接",
  CONNECTING: "连接中",
  CONNECTED: "已连接",
  RECONNECTING: "重连中",
  UNAUTHORIZED: "等待登录",
};

const bridgeStatus = ref<BridgeStatus | null>(null);
const form = ref<BridgeConfigInput>({
  serverUrl: DEFAULT_BRIDGE_CONFIG.serverUrl,
  clientId: "",
  printers: [],
});
/** 设置页分区：门店营业设置（管理线，服务端生效）/ 本机硬件（本机生效，需确认+留痕） */
type SettingsSection = "store" | "hardware";
const section = ref<SettingsSection>("store");
const hardwareConfirmOpen = ref(false);
let hardwareConfirmedThisSession = false;

function selectSection(target: SettingsSection): void {
  if (target === "hardware" && !hardwareConfirmedThisSession) {
    hardwareConfirmOpen.value = true;
    return;
  }
  section.value = target;
}

function confirmHardwareEntry(): void {
  hardwareConfirmedThisSession = true;
  hardwareConfirmOpen.value = false;
  section.value = "hardware";
  logLocal("进入本机硬件设置", "已确认本机配置仅影响当前设备");
}

/** 打开/聚焦后厨第二屏：复用当前门店工号身份，后厨无需另行登录 */
async function openKds(): Promise<void> {
  try {
    await desktop.window.openKds();
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "打开后厨大屏失败");
  }
}

/**
 * 本机操作留痕：不在主进程日志之外再建后端接口，纯本机配置走本机审计。
 * Electron 下落主进程 userData/local-audit.json（清缓存/重装不丢），浏览器调试降级 localStorage。
 */
const auditList = ref<LocalAuditEntry[]>([]);
let auditChain: Promise<void> = Promise.resolve();
function logLocal(action: string, detail: string): void {
  const entry = {
    action,
    detail,
    operator: authStore.user ? `${authStore.user.name}（${authStore.user.employeeNo}）` : "未登录",
    storeId: posStore.storeId || undefined,
  };
  // 串行链：连续操作时保证顺序，且留痕失败不阻断主流程（如保存配置）
  auditChain = auditChain.then(async () => {
    try {
      auditList.value = await appendLocalAudit(entry);
    } catch {
      // 本机留痕失败不阻断业务操作
    }
  });
}
async function refreshAudit(): Promise<void> {
  try {
    auditList.value = await listLocalAudit();
  } catch {
    auditList.value = [];
  }
}

const loading = ref(true);
const saving = ref(false);
const refreshing = ref(false);
const testingCode = ref<string | null>(null);
const autoLaunch = ref(false);
const appVersion = ref("");
const updateVersion = ref("");
let unsubscribeStatus: (() => void) | null = null;
let unsubscribeUpdate: (() => void) | null = null;

function applyConfigToForm(config: BridgeConfigInput): void {
  form.value = {
    serverUrl: config.serverUrl,
    clientId: config.clientId,
    printers: config.printers.map((p) => ({ ...p })),
  };
}

async function loadAll() {
  loading.value = true;
  try {
    const [status, version, launch] = await Promise.all([
      desktop.bridge.status(),
      desktop.version(),
      desktop.app.getAutoLaunch(),
    ]);
    bridgeStatus.value = status;
    applyConfigToForm(status.config);
    appVersion.value = version;
    autoLaunch.value = launch;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "读取本机配置失败");
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  await loadAll();
  await refreshAudit();
  unsubscribeStatus = desktop.bridge.onStatus((status) => {
    bridgeStatus.value = status;
  });
  unsubscribeUpdate = desktop.updater.onUpdate((info) => {
    updateVersion.value = info.version;
    toast.info(`新版本 ${info.version} 已下载，可在设置页重启安装`);
  });
});

onUnmounted(() => {
  unsubscribeStatus?.();
  unsubscribeUpdate?.();
});

// ---------- 门店出单设置（门店级开关：全店收银台共用，店长/经理或超管可改） ----------
const authStore = useAuthStore();
const posStore = usePosStore();
const queryClient = useQueryClient();
// 与后端 updateStore 字段级门槛同源：收银线（店长/经理）或总部配置写（超管）
const canEditTiming = computed(() =>
  authStore.hasPermission([POS_ACCESS_PERMISSION.cashier, PERMISSIONS.STORE_CONFIG_WRITE]),
);
const storesQuery = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const currentStore = computed(
  () => storesQuery.data.value?.find((s) => s.id === posStore.storeId) ?? null,
);
const timingDraft = ref<KitchenPrintTiming>("ON_ORDER");
watch(
  currentStore,
  (store) => {
    if (store) timingDraft.value = store.kitchenPrintTiming;
  },
  { immediate: true },
);
const timingSaving = ref(false);
const timingDirty = computed(
  () => Boolean(currentStore.value) && timingDraft.value !== currentStore.value!.kitchenPrintTiming,
);

// ---------- 云端打印设备（只读参考：本机绑定编码须与云端设备编码一致，否则任务无法路由到本机） ----------
const cloudPrinters = ref<PrintPrinter[]>([]);
const cloudPrintersState = ref<"idle" | "loading" | "ok" | "unavailable">("idle");
const cloudPrinterByCode = computed(() => new Map(cloudPrinters.value.map((p) => [p.code, p])));
const cloudListStoreId = computed(() => posStore.storeId || currentStore.value?.id || null);
async function loadCloudPrinters(): Promise<void> {
  const storeId = cloudListStoreId.value;
  if (!storeId || !authStore.hasPermission(PERMISSIONS.PRINT_MANAGE)) {
    cloudPrinters.value = [];
    cloudPrintersState.value = "unavailable";
    return;
  }
  cloudPrintersState.value = "loading";
  try {
    const page = await printApi.printers({ storeId, pageSize: 100 });
    cloudPrinters.value = page.list;
    cloudPrintersState.value = "ok";
  } catch {
    // 无权限/网络异常：静默降级为手填编码，不阻塞本机硬件配置
    cloudPrinters.value = [];
    cloudPrintersState.value = "unavailable";
  }
}
watch(
  () => [authStore.user?.id ?? null, cloudListStoreId.value] as const,
  () => {
    void loadCloudPrinters();
  },
  { immediate: true },
);
function printerStatusLabel(status: PrintPrinter["status"]): string {
  return status === "ENABLED" ? "启用" : "停用";
}
function matchedCloudPrinter(code: string): PrintPrinter | undefined {
  return cloudPrinterByCode.value.get(code.trim());
}
function cloudPrinterSummary(code: string): string {
  const matched = matchedCloudPrinter(code);
  if (!matched) return "";
  return `${kindLabel(matched.kind)} · ${matched.name} · ${printerStatusLabel(matched.status)}`;
}
function onCodePicked(printer: { code: string; name: string }): void {
  const matched = matchedCloudPrinter(printer.code);
  if (matched && !printer.name.trim()) printer.name = matched.name;
}

async function saveTiming() {
  const store = currentStore.value;
  if (!store || !canEditTiming.value || timingSaving.value || !timingDirty.value) return;
  timingSaving.value = true;
  try {
    const previous = store.kitchenPrintTiming;
    await storeApi.updateStore(store.id, { kitchenPrintTiming: timingDraft.value });
    logLocal(
      "修改门店出单时机",
      `${currentStore.value?.name ?? store.id}：${KITCHEN_PRINT_TIMING_LABELS[previous]} → ${KITCHEN_PRINT_TIMING_LABELS[timingDraft.value]}`,
    );
    toast.success(
      `出单时机已设为「${KITCHEN_PRINT_TIMING_LABELS[timingDraft.value]}」，全店收银台立即生效`,
    );
    await queryClient.invalidateQueries({ queryKey: ["stores"] });
  } catch {
    // 请求层已提示（无权限 403 等）
  } finally {
    timingSaving.value = false;
  }
}

// ---------- 后厨大屏展示配置（门店级，全店大屏共用；店长/经理或超管可改，保存后实时下发） ----------
const kdsDraft = ref<KdsConfig>({ ...DEFAULT_KDS_CONFIG });
watch(
  currentStore,
  (store) => {
    if (!store) return;
    kdsDraft.value = {
      autoRotate: store.kdsAutoRotate,
      rotateSeconds: store.kdsRotateSeconds,
      rotateOrder: store.kdsRotateOrder,
      showWaitTime: store.kdsShowWaitTime,
    };
  },
  { immediate: true },
);
const kdsSaving = ref(false);
const kdsDirty = computed(() => {
  const store = currentStore.value;
  if (!store) return false;
  const d = kdsDraft.value;
  return (
    d.autoRotate !== store.kdsAutoRotate ||
    d.rotateSeconds !== store.kdsRotateSeconds ||
    d.rotateOrder !== store.kdsRotateOrder ||
    d.showWaitTime !== store.kdsShowWaitTime
  );
});
const kdsCanEdit = computed(() => canEditTiming.value && Boolean(currentStore.value));

/** 步进/滑杆都夹在 2–30 秒，保证提交值永远通过后端校验 */
function setRotateSeconds(value: number): void {
  if (!Number.isFinite(value)) return;
  kdsDraft.value.rotateSeconds = Math.min(
    KDS_ROTATE_SECONDS_MAX,
    Math.max(KDS_ROTATE_SECONDS_MIN, Math.round(value)),
  );
}
function stepRotateSeconds(delta: number): void {
  setRotateSeconds(kdsDraft.value.rotateSeconds + delta);
}
function setRotateOrder(order: KdsRotateOrder): void {
  kdsDraft.value.rotateOrder = order;
}
/** 草稿是否已是默认值：决定「恢复默认」是否可点（与是否改动过已保存值无关） */
const kdsAtDefault = computed(() => {
  const d = kdsDraft.value;
  return (
    d.autoRotate === DEFAULT_KDS_CONFIG.autoRotate &&
    d.rotateSeconds === DEFAULT_KDS_CONFIG.rotateSeconds &&
    d.rotateOrder === DEFAULT_KDS_CONFIG.rotateOrder &&
    d.showWaitTime === DEFAULT_KDS_CONFIG.showWaitTime
  );
});
function resetKdsDraft(): void {
  kdsDraft.value = { ...DEFAULT_KDS_CONFIG };
}

async function saveKdsConfig(): Promise<void> {
  const store = currentStore.value;
  if (!store || !kdsCanEdit.value || kdsSaving.value || !kdsDirty.value) return;
  kdsSaving.value = true;
  try {
    const d = kdsDraft.value;
    await storeApi.updateStore(store.id, {
      kdsAutoRotate: d.autoRotate,
      kdsRotateSeconds: d.rotateSeconds,
      kdsRotateOrder: d.rotateOrder,
      kdsShowWaitTime: d.showWaitTime,
    });
    logLocal(
      "修改后厨大屏配置",
      `${store.name}：${d.autoRotate ? `自动轮换 ${d.rotateSeconds} 秒` : "手动切换"} · ${KDS_ROTATE_ORDER_LABELS[d.rotateOrder]}${d.showWaitTime ? "" : " · 隐藏等待时长"}`,
    );
    toast.success("大屏配置已保存，本店后厨大屏即时生效");
    await queryClient.invalidateQueries({ queryKey: ["stores"] });
  } catch {
    // 请求层已提示（无权限 403 / 参数校验 400 等）
  } finally {
    kdsSaving.value = false;
  }
}

// ---------- 顾客扫码点单（门店只保留运营快捷开关；主题/模板/品牌/公告由总部管理后台统一配置） ----------
const consumerQuery = useQuery({
  queryKey: computed(() => ["consumer-settings", posStore.storeId]),
  queryFn: () => storeApi.consumerSettings(posStore.storeId),
  enabled: computed(() => Boolean(posStore.storeId)),
});
const consumerDraft = ref({
  orderingEnabled: false,
  acceptingOrders: true,
  allowSelfOpen: true,
});
watch(
  () => consumerQuery.data.value,
  (settings) => {
    if (!settings) return;
    consumerDraft.value = {
      orderingEnabled: settings.orderingEnabled,
      acceptingOrders: settings.acceptingOrders,
      allowSelfOpen: settings.allowSelfOpen,
    };
  },
  { immediate: true },
);
const consumerThemeLabel = computed(() => {
  const preset = consumerQuery.data.value?.themePreset;
  return preset ? CONSUMER_THEME_PRESET_LABELS[preset] : "—";
});
const consumerTemplateLabel = computed(() => {
  const key = consumerQuery.data.value?.templateKey;
  return key ? CONSUMER_TEMPLATE_LABELS[key] : "—";
});
const consumerSaving = ref(false);
const consumerDirty = computed(() => {
  const saved = consumerQuery.data.value;
  if (!saved) return false;
  const d = consumerDraft.value;
  return (
    d.orderingEnabled !== saved.orderingEnabled ||
    d.acceptingOrders !== saved.acceptingOrders ||
    d.allowSelfOpen !== saved.allowSelfOpen
  );
});
async function saveConsumerSettings() {
  const storeId = posStore.storeId;
  if (!storeId || !canEditTiming.value || consumerSaving.value || !consumerDirty.value) return;
  consumerSaving.value = true;
  try {
    const d = consumerDraft.value;
    // 仅提交门店运营快捷开关；品牌/视觉字段由总部管理后台维护，后端字段级权限也会拒绝门店越界修改
    await storeApi.updateConsumerSettings(storeId, {
      orderingEnabled: d.orderingEnabled,
      acceptingOrders: d.acceptingOrders,
      allowSelfOpen: d.allowSelfOpen,
    });
    toast.success("门店点单开关已更新，顾客刷新页面后生效");
    await queryClient.invalidateQueries({ queryKey: ["consumer-settings", storeId] });
  } catch {
    // 请求层已提示
  } finally {
    consumerSaving.value = false;
  }
}

// ---------- 状态展示 ----------

const bridgeTone = computed(() => {
  const s = bridgeStatus.value;
  if (!s) return "bg-muted text-muted-foreground";
  if (!s.configured) return "bg-muted text-muted-foreground";
  if (!s.authenticated || s.socketState === "UNAUTHORIZED") return "bg-amber-100 text-amber-800";
  if (s.printers.some((p) => p.paperOut)) return "bg-amber-100 text-amber-800";
  if (s.printers.some((p) => p.error || !p.online)) return "bg-red-100 text-red-700";
  if (s.socketState === "CONNECTED") return "bg-emerald-100 text-emerald-700";
  return "bg-amber-100 text-amber-800";
});

const bridgeText = computed(() => {
  const s = bridgeStatus.value;
  if (!s) return "读取中…";
  if (!s.configured) return "未绑定本机打印机";
  if (!s.authenticated) return "等待登录收银台";
  return `云端${SOCKET_STATE_LABELS[s.socketState]}`;
});

function printerTone(printer: PrinterRuntimeStatus): string {
  if (printer.paperOut) return "bg-amber-100 text-amber-800";
  if (printer.error || !printer.online) return "bg-red-100 text-red-700";
  return "bg-emerald-100 text-emerald-700";
}

function printerText(printer: PrinterRuntimeStatus): string {
  if (printer.error) return printer.error;
  if (printer.paperOut) return "缺纸";
  if (printer.coverOpen) return "开盖";
  if (printer.checkedAt === null) return "未探测";
  return printer.online ? "在线" : "离线";
}

const clearHistoryOpen = ref(false);

const historyClass: Record<PrintAckResult, string> = {
  PRINTED: "bg-emerald-100 text-emerald-700",
  FAILED_BEFORE_PRINT: "bg-amber-100 text-amber-800",
  UNKNOWN_AFTER_SEND: "bg-red-100 text-red-700",
};

function kindLabel(kind: string): string {
  return PRINT_PRINTER_KIND_LABELS[kind as PrintPrinterKind] ?? kind;
}

// ---------- 打印机绑定编辑 ----------

function addPrinter(): void {
  form.value.printers.push({
    code: "",
    name: "",
    transport: "NETWORK",
    address: "",
    paperWidth: 80,
    profileId: "",
    encoding: DEFAULT_PRINT_ENCODING,
  });
}

function removePrinter(index: number): void {
  form.value.printers.splice(index, 1);
}

function validateForm(): string | null {
  if (!/^https?:\/\/[^\s]+$/i.test(form.value.serverUrl.trim()))
    return "云端服务地址须为 http(s) 地址";
  const seen = new Set<string>();
  for (const [index, printer] of form.value.printers.entries()) {
    const code = printer.code.trim();
    if (!code) return `第 ${index + 1} 台打印机缺少设备编码`;
    if (seen.has(code)) return `设备编码重复：${code}`;
    seen.add(code);
    if (cloudPrintersState.value === "ok") {
      const matched = matchedCloudPrinter(code);
      if (!matched) {
        return cloudPrinters.value.length === 0
          ? "本店尚未在管理后台配置云端打印设备，请先到 web 管理后台「打印设备」添加后再绑定"
          : `设备编码 ${code} 不在本店云端打印设备列表中，请从列表选择或到管理后台核对`;
      }
      if (matched.status !== "ENABLED") {
        return `云端设备 ${code}（${kindLabel(matched.kind)}）已停用，请到管理后台启用或改绑其他设备`;
      }
    }
    if (printer.transport === "NETWORK" && !printer.address.trim()) {
      return `打印机 ${code} 需填写网口地址（如 192.168.1.50:9100）`;
    }
    if (printer.transport === "SERIAL" && !printer.address.trim()) {
      return `打印机 ${code} 需填写串口（如 COM3）`;
    }
  }
  return null;
}

async function save() {
  if (saving.value) return;
  const invalid = validateForm();
  if (invalid) {
    toast.error(invalid);
    return;
  }
  saving.value = true;
  try {
    const payload: BridgeConfigInput = {
      serverUrl: form.value.serverUrl.trim(),
      clientId: form.value.clientId.trim(),
      printers: form.value.printers.map((p) => ({
        ...p,
        code: p.code.trim(),
        name: p.name.trim() || p.code.trim(),
        address: p.address.trim(),
        profileId: p.profileId.trim(),
        encoding: p.encoding.trim() || DEFAULT_PRINT_ENCODING,
      })),
    };
    const status = await desktop.bridge.saveConfig(payload);
    bridgeStatus.value = status;
    applyConfigToForm(status.config);
    logLocal(
      "保存本机打印配置",
      `绑定 ${payload.printers.length} 台打印机，云端 ${payload.serverUrl}`,
    );
    toast.success(status.configured ? "配置已保存，打印桥已重连" : "配置已保存");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

async function testPrint(code: string) {
  if (testingCode.value) return;
  testingCode.value = code;
  try {
    const result = await desktop.bridge.testPrint(code);
    logLocal("本机测试打印", `设备 ${code}：${result.ok ? "发送成功" : (result.error ?? "失败")}`);
    if (result.ok) toast.success(`测试页已发送到 ${code}`);
    else toast.error(result.error ?? "测试打印失败");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "测试打印失败");
  } finally {
    testingCode.value = null;
  }
}

async function refreshStatus() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    bridgeStatus.value = await desktop.bridge.refreshStatus();
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "刷新状态失败");
  } finally {
    refreshing.value = false;
  }
}

async function reconnect() {
  try {
    bridgeStatus.value = await desktop.bridge.reconnect();
    logLocal("重启打印桥", "手动重连云端打印服务");
    toast.success("打印桥已重连");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "重连失败");
  }
}

const clearAuditOpen = ref(false);

async function clearHistory() {
  try {
    const count = bridgeStatus.value?.history.length ?? 0;
    bridgeStatus.value = await desktop.bridge.clearHistory();
    clearHistoryOpen.value = false;
    logLocal("清空本机打印历史", `删除 ${count} 条打印记录`);
    toast.success("本机打印历史已清空");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "清空失败");
  }
}

async function clearAudit() {
  try {
    auditList.value = await clearLocalAudit(
      authStore.user ? `${authStore.user.name}（${authStore.user.employeeNo}）` : "未登录",
    );
    clearAuditOpen.value = false;
    toast.success("本机操作留痕已清空（保留一条清空记录）");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "清空失败");
  }
}

async function toggleAutoLaunch() {
  try {
    autoLaunch.value = await desktop.app.setAutoLaunch(!autoLaunch.value);
    logLocal("开机自启设置", autoLaunch.value ? "开启并驻留托盘" : "关闭");
    toast.success(autoLaunch.value ? "已开启开机自启" : "已关闭开机自启");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "设置失败");
  }
}

async function checkUpdate() {
  try {
    const result = await desktop.updater.check();
    if (result.available) toast.info(`发现新版本 ${result.version ?? ""}，正在后台下载`);
    else toast.success(appVersion.value ? "当前已是最新版本" : "开发环境不检查更新");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "检查更新失败");
  }
}

async function installUpdate() {
  try {
    await desktop.updater.install();
    logLocal("安装本机更新", `升级至 v${updateVersion.value}`);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "安装更新失败");
  }
}

function transportLabel(transport: PrinterTransport): string {
  return PRINTER_TRANSPORT_LABELS[transport];
}

function addressPlaceholder(transport: PrinterTransport): string {
  if (transport === "NETWORK") return "192.168.1.50:9100";
  if (transport === "USB") return "04b8:0202（留空自动选首台 USB 打印机）";
  return "COM3";
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between border-b bg-card px-5 py-3">
      <div>
        <h1 class="text-lg font-semibold">设置</h1>
        <p class="text-xs text-muted-foreground">
          门店营业设置（管理线，服务端生效）与本机硬件配置（本机生效）分开管理
        </p>
      </div>
      <span class="text-xs text-muted-foreground">版本 v{{ appVersion || "—" }}</span>
    </header>

    <!-- 两个分区：门店营业设置走服务端权限门槛；本机硬件仅影响当前设备，进入需确认且操作留痕 -->
    <nav class="flex shrink-0 gap-1 border-b bg-card px-5">
      <button
        class="border-b-2 px-4 py-2.5 text-sm font-medium transition-colors"
        :class="
          section === 'store'
            ? 'border-primary text-primary'
            : 'border-transparent text-muted-foreground hover:text-foreground'
        "
        @click="selectSection('store')"
      >
        门店营业设置
      </button>
      <button
        class="border-b-2 px-4 py-2.5 text-sm font-medium transition-colors"
        :class="
          section === 'hardware'
            ? 'border-primary text-primary'
            : 'border-transparent text-muted-foreground hover:text-foreground'
        "
        @click="selectSection('hardware')"
      >
        本机硬件
        <span class="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800"
          >需确认</span
        >
      </button>
    </nav>

    <div class="min-h-0 flex-1 overflow-y-auto p-5">
      <p
        v-if="!isDesktop && section === 'hardware'"
        class="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800"
      >
        当前在浏览器中调试，打印桥配置需在桌面客户端内使用。
      </p>

      <!-- ============ 分区一：门店营业设置（管理线，改服务端配置，需权限） ============ -->
      <div v-if="section === 'store'" class="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <section class="rounded-xl border bg-card p-5">
          <div class="mb-1 flex items-center justify-between">
            <h2 class="text-base font-semibold">门店出单设置</h2>
            <span class="text-xs text-muted-foreground">{{
              currentStore?.name ?? "未选择门店"
            }}</span>
          </div>
          <p class="mb-3 text-xs text-muted-foreground">
            门店级「出单时机」，全店收银台共用；结账单（小票）不受影响，恒在收款成功时出。
          </p>
          <div class="space-y-2">
            <label
              v-for="timing in KITCHEN_PRINT_TIMINGS"
              :key="timing"
              class="flex items-start gap-2 rounded-lg border p-3 text-sm transition-colors"
              :class="[
                timingDraft === timing ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
                !canEditTiming ? 'cursor-not-allowed opacity-80' : 'cursor-pointer',
              ]"
            >
              <input
                v-model="timingDraft"
                type="radio"
                name="kitchen-print-timing"
                :value="timing"
                class="mt-1 size-4"
                :disabled="!canEditTiming || timingSaving || !currentStore"
              />
              <span class="min-w-0">
                <span class="block font-medium">{{ KITCHEN_PRINT_TIMING_LABELS[timing] }}</span>
                <span class="mt-0.5 block text-xs text-muted-foreground">{{
                  KITCHEN_PRINT_TIMING_HINTS[timing]
                }}</span>
              </span>
            </label>
          </div>
          <div class="mt-3 flex items-center justify-between gap-2">
            <span class="text-xs text-muted-foreground">
              {{ canEditTiming ? "修改后对全店生效（含其他收银台）" : "仅店长/经理或超管可修改" }}
            </span>
            <button
              class="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
              :disabled="!canEditTiming || !timingDirty || timingSaving"
              @click="saveTiming"
            >
              {{ timingSaving ? "保存中…" : "保存出单时机" }}
            </button>
          </div>
        </section>

        <section class="rounded-xl border bg-card p-5">
          <h2 class="mb-3 text-base font-semibold">当前门店</h2>
          <dl class="space-y-2 text-sm">
            <div class="flex justify-between">
              <dt class="text-muted-foreground">门店名称</dt>
              <dd class="font-medium">{{ currentStore?.name ?? "未选择门店" }}</dd>
            </div>
            <div class="flex justify-between">
              <dt class="text-muted-foreground">门店 ID</dt>
              <dd class="font-mono text-xs">{{ currentStore?.id ?? "—" }}</dd>
            </div>
            <div class="flex justify-between">
              <dt class="text-muted-foreground">营业时间</dt>
              <dd class="font-medium">{{ currentStore?.businessHours || "未设置" }}</dd>
            </div>
          </dl>
          <p class="mt-3 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            以上为门店级配置，改动即时同步全店收银台。菜品、价格、桌台档案请到管理后台维护。
          </p>
        </section>

        <section class="rounded-xl border bg-card p-5 xl:col-span-2">
          <div class="mb-1 flex items-center justify-between">
            <h2 class="text-base font-semibold">后厨第二屏 · 大屏配置</h2>
            <span class="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">全店共用</span>
          </div>
          <p class="mb-3 text-xs text-muted-foreground">
            优先投到外接显示器，没有外接屏则在本屏全屏展示；后厨无需登录。下面只配置「怎么展示」，
            上齐/划单仍在其他端操作；大屏始终只读，且不显示轮换秒数或倒计时。
          </p>

          <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <!-- 左：轮换 -->
            <div class="space-y-4 rounded-lg border p-4">
              <div class="flex items-center justify-between gap-3">
                <div>
                  <div class="text-sm font-medium">自动轮换</div>
                  <div class="mt-0.5 text-xs text-muted-foreground">
                    关闭后固定当前桌，由后厨点大屏右侧桌台手动切换
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="kdsDraft.autoRotate"
                  class="relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50"
                  :class="kdsDraft.autoRotate ? 'bg-primary' : 'bg-muted-foreground/30'"
                  :disabled="!kdsCanEdit || kdsSaving"
                  @click="kdsDraft.autoRotate = !kdsDraft.autoRotate"
                >
                  <span
                    class="absolute top-0.5 size-5 rounded-full bg-white shadow transition-all"
                    :class="kdsDraft.autoRotate ? 'left-[22px]' : 'left-0.5'"
                  />
                </button>
              </div>

              <div :class="kdsDraft.autoRotate ? '' : 'opacity-50'">
                <div class="flex items-center justify-between gap-3">
                  <div>
                    <div class="text-sm font-medium">每桌停留时间</div>
                    <div class="mt-0.5 text-xs text-muted-foreground">
                      只在大屏生效，不在屏上显示秒数；{{ KDS_ROTATE_SECONDS_MIN }}–{{ KDS_ROTATE_SECONDS_MAX }} 秒
                    </div>
                  </div>
                  <div class="flex shrink-0 items-center overflow-hidden rounded-lg border">
                    <button
                      type="button"
                      class="flex h-9 w-9 items-center justify-center bg-muted/50 text-base disabled:opacity-40"
                      :disabled="!kdsCanEdit || !kdsDraft.autoRotate || kdsDraft.rotateSeconds <= KDS_ROTATE_SECONDS_MIN"
                      @click="stepRotateSeconds(-1)"
                    >−</button>
                    <span class="flex h-9 w-20 items-center justify-center border-x text-base font-bold tabular-nums">
                      {{ kdsDraft.rotateSeconds }}<span class="ml-1 text-xs font-normal text-muted-foreground">秒</span>
                    </span>
                    <button
                      type="button"
                      class="flex h-9 w-9 items-center justify-center bg-muted/50 text-base disabled:opacity-40"
                      :disabled="!kdsCanEdit || !kdsDraft.autoRotate || kdsDraft.rotateSeconds >= KDS_ROTATE_SECONDS_MAX"
                      @click="stepRotateSeconds(1)"
                    >＋</button>
                  </div>
                </div>
                <div class="mt-3 flex flex-wrap items-center gap-1.5">
                  <button
                    v-for="sec in KDS_ROTATE_SECONDS_PRESETS"
                    :key="sec"
                    type="button"
                    class="rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-50"
                    :class="kdsDraft.rotateSeconds === sec
                      ? 'border-primary bg-primary/10 font-semibold text-primary'
                      : 'text-muted-foreground hover:bg-muted/50'"
                    :disabled="!kdsCanEdit || !kdsDraft.autoRotate"
                    @click="setRotateSeconds(sec)"
                  >{{ sec }} 秒</button>
                  <input
                    type="range"
                    class="ml-1 min-w-24 flex-1 accent-primary"
                    :min="KDS_ROTATE_SECONDS_MIN"
                    :max="KDS_ROTATE_SECONDS_MAX"
                    step="1"
                    :value="kdsDraft.rotateSeconds"
                    :disabled="!kdsCanEdit || !kdsDraft.autoRotate"
                    aria-label="每桌停留秒数"
                    @input="setRotateSeconds(Number(($event.target as HTMLInputElement).value))"
                  />
                </div>
              </div>

              <div>
                <div class="mb-1.5 text-sm font-medium">轮换顺序</div>
                <div class="grid grid-cols-2 gap-2">
                  <label
                    v-for="order in KDS_ROTATE_ORDERS"
                    :key="order"
                    class="cursor-pointer rounded-lg border p-2.5 text-xs transition-colors"
                    :class="[
                      kdsDraft.rotateOrder === order ? 'border-primary bg-primary/5' : 'hover:bg-muted/40',
                      !kdsCanEdit ? 'cursor-not-allowed opacity-70' : '',
                    ]"
                  >
                    <input
                      type="radio"
                      class="sr-only"
                      name="kds-rotate-order"
                      :value="order"
                      :checked="kdsDraft.rotateOrder === order"
                      :disabled="!kdsCanEdit || kdsSaving"
                      @change="setRotateOrder(order)"
                    />
                    <span class="block font-semibold">{{ KDS_ROTATE_ORDER_LABELS[order] }}</span>
                    <span class="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                      {{ KDS_ROTATE_ORDER_HINTS[order] }}
                    </span>
                  </label>
                </div>
              </div>
            </div>

            <!-- 右：显示 + 预览 -->
            <div class="flex flex-col gap-4">
              <div class="flex items-center justify-between gap-3 rounded-lg border p-4">
                <div>
                  <div class="text-sm font-medium">显示等待时长</div>
                  <div class="mt-0.5 text-xs text-muted-foreground">
                    桌卡右上角显示「已等 X 分」，中性灰、仅提示，不标红不催单
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="kdsDraft.showWaitTime"
                  class="relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50"
                  :class="kdsDraft.showWaitTime ? 'bg-primary' : 'bg-muted-foreground/30'"
                  :disabled="!kdsCanEdit || kdsSaving"
                  @click="kdsDraft.showWaitTime = !kdsDraft.showWaitTime"
                >
                  <span
                    class="absolute top-0.5 size-5 rounded-full bg-white shadow transition-all"
                    :class="kdsDraft.showWaitTime ? 'left-[22px]' : 'left-0.5'"
                  />
                </button>
              </div>

              <div class="flex-1 rounded-lg border border-dashed bg-muted/30 p-4">
                <div class="mb-2 text-xs text-muted-foreground">大屏上只会看到（示意）</div>
                <div class="flex gap-1.5">
                  <span
                    v-for="(t, i) in ['A01 菜品', 'A03', 'A02', 'B05', '外带']"
                    :key="t"
                    class="flex h-9 flex-1 items-center justify-center rounded-md text-[11px]"
                    :class="i === 0 ? 'bg-amber-500 font-bold text-white' : 'bg-muted text-muted-foreground'"
                  >{{ t }}</span>
                </div>
                <p class="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">
                  没有「几秒后换桌 / 倒计时 / 进度条」字样；轮换节奏是后台配置，不展示给后厨。
                </p>
              </div>
            </div>
          </div>

          <div class="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-2">
              <button
                class="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
                :disabled="!isDesktop"
                @click="openKds"
              >
                打开后厨大屏
              </button>
              <span v-if="!isDesktop" class="text-xs text-amber-600">需在桌面客户端内使用</span>
            </div>
            <div class="flex items-center gap-2">
              <span v-if="!canEditTiming" class="text-xs text-muted-foreground">仅店长/经理或超管可修改</span>
              <span v-else-if="!kdsDirty" class="text-xs text-muted-foreground">保存后本店大屏即时生效，无需重启</span>
              <button
                class="h-9 rounded-lg border px-3 text-sm disabled:opacity-50"
                :disabled="!kdsCanEdit || kdsSaving || kdsAtDefault"
                @click="resetKdsDraft"
              >恢复默认（5 秒）</button>
              <button
                class="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
                :disabled="!kdsCanEdit || kdsSaving || !kdsDirty"
                @click="saveKdsConfig"
              >{{ kdsSaving ? "保存中…" : "保存大屏配置" }}</button>
            </div>
          </div>
        </section>
      </div>

      <!-- ============ 分区二：本机硬件（本机生效，进入需确认 + 操作留痕） ============ -->
      <div v-else class="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <!-- 左：本机打印机绑定 -->
        <section class="rounded-xl border bg-card p-5 xl:col-span-3">
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-base font-semibold">本机打印机绑定</h2>
            <span class="rounded-full px-3 py-1 text-xs font-medium" :class="bridgeTone">{{
              bridgeText
            }}</span>
          </div>

          <p v-if="loading" class="py-10 text-center text-sm text-muted-foreground">
            读取本机配置…
          </p>
          <div v-else class="space-y-4">
            <div class="grid grid-cols-2 gap-3">
              <label class="col-span-2 flex flex-col gap-1 text-sm">
                <span class="font-medium">云端服务地址</span>
                <input
                  v-model="form.serverUrl"
                  type="text"
                  placeholder="https://pos.example.com"
                  class="h-10 rounded-lg border px-3"
                />
                <span class="text-xs text-muted-foreground">
                  不带 /api/v1；打印桥靠当前登录会话连接云端，登录后自动注册并补拉待打任务
                </span>
              </label>
              <div
                class="col-span-2 flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2 text-xs"
              >
                <span class="text-muted-foreground">本机客户端标识（用于同店多机精确路由）</span>
                <span class="font-mono text-foreground">{{
                  form.clientId || "保存后自动生成"
                }}</span>
              </div>
            </div>

            <datalist id="cloud-printers-datalist">
              <option
                v-for="item in cloudPrinters"
                :key="item.id"
                :value="item.code"
                :label="`${item.name}（${kindLabel(item.kind)} · ${printerStatusLabel(item.status)}）`"
              />
            </datalist>
            <div class="space-y-3">
              <div
                v-for="(printer, index) in form.printers"
                :key="index"
                class="rounded-xl border p-4"
              >
                <div class="mb-3 flex items-center justify-between">
                  <span class="text-sm font-semibold">打印机 {{ index + 1 }}</span>
                  <div class="flex items-center gap-2">
                    <button
                      class="rounded-md border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
                      :disabled="testingCode === printer.code || !printer.code.trim()"
                      @click="testPrint(printer.code.trim())"
                    >
                      {{ testingCode === printer.code ? "打印中…" : "测试打印" }}
                    </button>
                    <button
                      class="rounded-md p-1.5 text-red-600 hover:bg-red-50"
                      title="移除"
                      @click="removePrinter(index)"
                    >
                      <Trash2 class="size-4" />
                    </button>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <label class="flex flex-col gap-1 text-sm">
                    <span class="flex items-center justify-between font-medium">
                      <span>设备编码（云端）</span>
                      <span
                        v-if="cloudPrintersState === 'ok'"
                        class="text-xs font-normal text-muted-foreground"
                      >
                        本店云端设备 {{ cloudPrinters.length }} 台
                      </span>
                    </span>
                    <input
                      v-model="printer.code"
                      type="text"
                      list="cloud-printers-datalist"
                      placeholder="管理后台「打印设备」里的编码，如 FRONT-01"
                      class="h-10 rounded-lg border px-3"
                      @change="onCodePicked(printer)"
                    />
                    <span
                      v-if="
                        cloudPrintersState === 'ok' &&
                        printer.code.trim() &&
                        !matchedCloudPrinter(printer.code)
                      "
                      class="text-xs text-red-600"
                    >
                      未在本店云端设备中找到该编码，保存前请核对
                    </span>
                    <span
                      v-else-if="cloudPrintersState === 'ok' && matchedCloudPrinter(printer.code)"
                      class="text-xs text-muted-foreground"
                    >
                      {{ cloudPrinterSummary(printer.code) }}
                    </span>
                    <span
                      v-else-if="cloudPrintersState === 'ok' && cloudPrinters.length === 0"
                      class="text-xs text-amber-600"
                    >
                      本店还没有云端打印设备，请先到 web 管理后台「打印设备」添加
                    </span>
                    <span
                      v-else-if="cloudPrintersState === 'unavailable'"
                      class="text-xs text-muted-foreground"
                    >
                      云端设备列表未加载（无权限或网络异常），请与管理后台「打印设备」核对编码
                    </span>
                  </label>
                  <label class="flex flex-col gap-1 text-sm">
                    <span class="font-medium">本机名称</span>
                    <input
                      v-model="printer.name"
                      type="text"
                      placeholder="如：前台小票机"
                      class="h-10 rounded-lg border px-3"
                    />
                  </label>
                  <label class="flex flex-col gap-1 text-sm">
                    <span class="font-medium">连接方式</span>
                    <select
                      v-model="printer.transport"
                      class="h-10 rounded-lg border bg-background px-3"
                    >
                      <option
                        v-for="transport in PRINTER_TRANSPORTS"
                        :key="transport"
                        :value="transport"
                      >
                        {{ transportLabel(transport) }}
                      </option>
                    </select>
                  </label>
                  <label class="flex flex-col gap-1 text-sm">
                    <span class="font-medium">纸宽</span>
                    <select
                      v-model.number="printer.paperWidth"
                      class="h-10 rounded-lg border bg-background px-3"
                    >
                      <option v-for="width in PRINTER_PAPER_WIDTHS" :key="width" :value="width">
                        {{ width }}mm
                      </option>
                    </select>
                  </label>
                  <label class="col-span-2 flex flex-col gap-1 text-sm">
                    <span class="font-medium">打印机地址</span>
                    <input
                      v-model="printer.address"
                      type="text"
                      :placeholder="addressPlaceholder(printer.transport)"
                      class="h-10 rounded-lg border px-3"
                    />
                  </label>
                  <label class="flex flex-col gap-1 text-sm">
                    <span class="font-medium">机型 Profile</span>
                    <select
                      v-model="printer.profileId"
                      class="h-10 rounded-lg border bg-background px-3"
                    >
                      <option
                        v-for="profile in PROFILE_OPTIONS"
                        :key="profile.id"
                        :value="profile.id"
                      >
                        {{ profile.label }}
                      </option>
                    </select>
                  </label>
                  <label class="flex flex-col gap-1 text-sm">
                    <span class="font-medium">文本编码</span>
                    <input
                      v-model="printer.encoding"
                      type="text"
                      placeholder="gb18030"
                      class="h-10 rounded-lg border px-3"
                    />
                  </label>
                </div>
              </div>

              <button
                class="flex h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed text-sm text-muted-foreground hover:bg-muted"
                @click="addPrinter"
              >
                <Plus class="size-4" />
                添加打印机绑定
              </button>
            </div>

            <div class="flex flex-wrap gap-2 pt-1">
              <button
                class="h-11 rounded-lg bg-primary px-6 text-sm font-semibold text-primary-foreground disabled:opacity-50"
                :disabled="saving"
                @click="save"
              >
                {{ saving ? "保存中…" : "保存并重连" }}
              </button>
              <button class="h-11 rounded-lg border px-4 text-sm hover:bg-muted" @click="reconnect">
                重启打印桥
              </button>
            </div>
            <p class="text-xs text-muted-foreground">
              测试打印直接驱动本机打印机，不依赖云端；云端下发按「设备编码」匹配本机绑定，未绑定的编码会回执发出前失败交后台处理。
            </p>
          </div>
        </section>

        <!-- 右：打印桥状态与本机选项 -->
        <div class="space-y-5 xl:col-span-2">
          <section class="rounded-xl border bg-card p-5">
            <div class="mb-1 flex items-center justify-between">
              <h2 class="text-base font-semibold">顾客扫码点单</h2>
              <span class="text-xs text-muted-foreground">{{
                currentStore?.name ?? "未选择门店"
              }}</span>
            </div>
            <p class="mb-3 text-xs text-muted-foreground">
              门店只负责开放/接单/自助开台三个快捷开关；仅影响顾客自助入口，不影响店内员工点单。
              主题风格、布局模板、公告与 Logo/封面/主标题等品牌素材由总部在管理后台统一配置与发布。
            </p>
            <div
              v-if="consumerQuery.isPending.value"
              class="py-4 text-center text-xs text-muted-foreground"
            >
              加载中…
            </div>
            <div v-else class="space-y-2.5 text-sm">
              <label class="flex items-center justify-between gap-3 rounded-lg border p-3">
                <span class="min-w-0">
                  <span class="block font-medium">开启扫码点单</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground"
                    >关闭后顾客扫码提示暂未开放；开启前请确认菜单价格已配置</span
                  >
                </span>
                <input
                  v-model="consumerDraft.orderingEnabled"
                  type="checkbox"
                  class="size-4 shrink-0"
                  :disabled="!canEditTiming || !currentStore"
                />
              </label>
              <label class="flex items-center justify-between gap-3 rounded-lg border p-3">
                <span class="min-w-0">
                  <span class="block font-medium">正常接单</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground"
                    >高峰或临时情况可暂停接单，顾客仍可查看已下单内容</span
                  >
                </span>
                <input
                  v-model="consumerDraft.acceptingOrders"
                  type="checkbox"
                  class="size-4 shrink-0"
                  :disabled="!canEditTiming || !currentStore"
                />
              </label>
              <label class="flex items-center justify-between gap-3 rounded-lg border p-3">
                <span class="min-w-0">
                  <span class="block font-medium">允许顾客自助开台</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground"
                    >关闭后需服务员先开台，顾客扫码才能加入本桌点单</span
                  >
                </span>
                <input
                  v-model="consumerDraft.allowSelfOpen"
                  type="checkbox"
                  class="size-4 shrink-0"
                  :disabled="!canEditTiming || !currentStore"
                />
              </label>
              <div class="rounded-lg border border-dashed bg-muted/30 p-3 text-xs">
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span
                    >当前主题：<span class="font-medium text-foreground">{{
                      consumerThemeLabel
                    }}</span></span
                  >
                  <span
                    >布局模板：<span class="font-medium text-foreground">{{
                      consumerTemplateLabel
                    }}</span></span
                  >
                </div>
                <p class="mt-1.5 leading-relaxed text-muted-foreground">
                  主题、布局模板、公告、Logo、封面、主标题与自定义强调色由总部管理后台统一配置并发布，门店端仅只读展示；如需调整请联系总部。
                </p>
              </div>
            </div>
            <div class="mt-3 flex items-center justify-between gap-2">
              <span class="text-xs text-muted-foreground">
                {{
                  canEditTiming
                    ? "仅保存门店运营开关；视觉与品牌配置由总部管理"
                    : "仅店长/经理或超管可修改"
                }}
              </span>
              <button
                class="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
                :disabled="!canEditTiming || !consumerDirty || consumerSaving || !currentStore"
                @click="saveConsumerSettings"
              >
                {{ consumerSaving ? "保存中…" : "保存点单配置" }}
              </button>
            </div>
          </section>

          <section class="rounded-xl border bg-card p-5">
            <div class="mb-3 flex items-center justify-between">
              <h2 class="text-base font-semibold">运行状态</h2>
              <button
                class="flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:bg-muted"
                @click="refreshStatus"
              >
                <RefreshCw class="size-3.5" />
                探测
              </button>
            </div>
            <dl class="space-y-2 text-sm">
              <div class="flex justify-between">
                <dt class="text-muted-foreground">登录会话</dt>
                <dd class="font-medium">{{ bridgeStatus?.authenticated ? "已激活" : "未激活" }}</dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">云端连接</dt>
                <dd class="font-medium">
                  {{ bridgeStatus ? SOCKET_STATE_LABELS[bridgeStatus.socketState] : "—" }}
                </dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">当前门店</dt>
                <dd class="font-mono text-xs">{{ bridgeStatus?.storeId ?? "—" }}</dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">待打印任务</dt>
                <dd class="font-medium tabular-nums">{{ bridgeStatus?.pendingJobs ?? 0 }}</dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">今日已打印</dt>
                <dd class="font-medium tabular-nums">{{ bridgeStatus?.printedToday ?? 0 }}</dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">最近打印</dt>
                <dd class="font-medium">{{ formatDateTime(bridgeStatus?.lastJobAt ?? null) }}</dd>
              </div>
              <div
                v-if="bridgeStatus?.lastError"
                class="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700"
              >
                {{ bridgeStatus.lastError }}
              </div>
            </dl>

            <div v-if="bridgeStatus?.printers.length" class="mt-4 space-y-2 border-t pt-3">
              <div
                v-for="printer in bridgeStatus.printers"
                :key="printer.code"
                class="flex items-center justify-between text-sm"
              >
                <span class="min-w-0 truncate">
                  {{ printer.name }}
                  <span class="ml-1 font-mono text-xs text-muted-foreground">{{
                    printer.code
                  }}</span>
                </span>
                <span
                  class="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium"
                  :class="printerTone(printer)"
                >
                  {{ printerText(printer) }}
                </span>
              </div>
            </div>
          </section>

          <section class="rounded-xl border bg-card p-5">
            <h2 class="mb-3 text-base font-semibold">本机选项</h2>
            <div class="space-y-3 text-sm">
              <label class="flex items-center justify-between">
                <span>开机自启并驻留托盘</span>
                <input
                  type="checkbox"
                  :checked="autoLaunch"
                  class="size-5"
                  @change="toggleAutoLaunch"
                />
              </label>
              <div class="flex items-center justify-between gap-2">
                <span>版本 v{{ appVersion || "—" }}</span>
                <button
                  class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
                  @click="checkUpdate"
                >
                  检查更新
                </button>
              </div>
              <button
                v-if="updateVersion"
                class="h-10 w-full rounded-lg bg-primary text-sm font-medium text-primary-foreground"
                @click="installUpdate"
              >
                重启并安装 v{{ updateVersion }}
              </button>
            </div>
          </section>
        </div>

        <!-- 本机打印历史 -->
        <section class="rounded-xl border bg-card p-5 xl:col-span-5">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <h2 class="text-base font-semibold">本机打印历史</h2>
              <p class="text-xs text-muted-foreground">
                仅记录本机处理过的任务；结果未知需在管理后台确认后补打（补打会生成新任务号）
              </p>
            </div>
            <button
              class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
              :disabled="!bridgeStatus?.history.length"
              @click="clearHistoryOpen = true"
            >
              清空
            </button>
          </div>
          <p
            v-if="!bridgeStatus?.history.length"
            class="py-6 text-center text-sm text-muted-foreground"
          >
            暂无打印记录
          </p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b text-left text-xs text-muted-foreground">
                  <th class="py-2 font-medium">任务号</th>
                  <th class="py-2 font-medium">类型</th>
                  <th class="py-2 font-medium">模板</th>
                  <th class="py-2 font-medium">打印机</th>
                  <th class="py-2 font-medium">结果</th>
                  <th class="py-2 font-medium">时间</th>
                  <th class="py-2 font-medium">说明</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="item in bridgeStatus?.history ?? []"
                  :key="item.taskNo + item.at"
                  class="border-b last:border-0"
                >
                  <td class="py-2.5 font-mono text-xs">{{ item.taskNo }}</td>
                  <td class="py-2.5">{{ kindLabel(item.kind) }}</td>
                  <td class="py-2.5 text-xs text-muted-foreground">{{ item.templateId }}</td>
                  <td class="py-2.5 font-mono text-xs">{{ item.printerCode }}</td>
                  <td class="py-2.5">
                    <span
                      class="rounded px-2 py-0.5 text-xs font-medium"
                      :class="historyClass[item.result]"
                    >
                      {{ PRINT_ACK_RESULT_LABELS[item.result] }}
                    </span>
                  </td>
                  <td class="py-2.5 text-xs">{{ formatDateTime(item.at) }}</td>
                  <td
                    class="max-w-56 truncate py-2.5 text-xs text-muted-foreground"
                    :title="item.reason ?? ''"
                  >
                    {{ item.reason ?? "—" }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- 本机操作留痕：硬件配置变更留本机审计，资金操作走服务端双人日志 -->
        <section class="rounded-xl border bg-card p-5 xl:col-span-5">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <h2 class="text-base font-semibold">本机操作留痕</h2>
              <p class="text-xs text-muted-foreground">
                仅记录本机硬件配置变更（最多 100
                条，清空浏览器数据会丢失资金外的本机记录）；资金操作一律走服务端双人审计。
              </p>
            </div>
            <button
              class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
              :disabled="!auditList.length"
              @click="clearAuditOpen = true"
            >
              清空
            </button>
          </div>
          <p v-if="!auditList.length" class="py-6 text-center text-sm text-muted-foreground">
            暂无本机操作记录
          </p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b text-left text-xs text-muted-foreground">
                  <th class="py-2 font-medium">时间</th>
                  <th class="py-2 font-medium">操作</th>
                  <th class="py-2 font-medium">详情</th>
                  <th class="py-2 font-medium">操作人</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(item, index) in auditList"
                  :key="item.at + index"
                  class="border-b last:border-0"
                >
                  <td class="py-2.5 text-xs">{{ formatDateTime(item.at) }}</td>
                  <td class="py-2.5 font-medium">{{ item.action }}</td>
                  <td
                    class="max-w-80 truncate py-2.5 text-xs text-muted-foreground"
                    :title="item.detail"
                  >
                    {{ item.detail }}
                  </td>
                  <td class="py-2.5 text-xs">{{ item.operator }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>

    <ConfirmDialog
      v-model:open="clearHistoryOpen"
      title="清空本机打印历史？"
      description="仅删除本机记录，不影响云端打印任务与补打审批；清空后无法恢复。"
      confirm-text="确认清空"
      danger
      @confirm="clearHistory"
    />
    <ConfirmDialog
      v-model:open="clearAuditOpen"
      title="清空本机操作留痕？"
      description="删除全部本机配置变更记录，清空动作本身会留一条系统记录；不影响服务端资金审计。"
      confirm-text="确认清空"
      danger
      @confirm="clearAudit"
    />
    <ConfirmDialog
      v-model:open="hardwareConfirmOpen"
      title="进入本机硬件设置"
      description="本机硬件配置（打印机绑定、测试打印、开机自启等）只影响当前这台收银机，不会同步到其他门店或设备。修改将被记录到本机操作留痕；如需调整门店级营业配置，请回到「门店营业设置」。"
      confirm-text="我已了解，进入"
      @confirm="confirmHardwareEntry"
    />
  </div>
</template>
