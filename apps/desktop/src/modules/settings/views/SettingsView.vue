<script setup lang="ts">
/**
 * 设置页（本机硬件配置，D1）：
 * 打印桥配置（服务地址/设备凭证/打印机传输与纸宽/编码）→ 保存并重连 → 测试打印；
 * 实时展示打印桥状态（Socket/打印机在线/缺纸/错误/待打任务）；开机自启、自动更新、打印历史与人工补打。
 */
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { RefreshCw } from "lucide-vue-next";
import {
  PRINT_DEVICE_ROLES,
  PRINT_DEVICE_ROLE_LABELS,
  PRINT_DEVICE_STATUS_LABELS,
  PRINT_JOB_STATUS_LABELS,
  PRINT_JOB_TYPE_LABELS,
  PRINT_PAPER_WIDTHS,
  PRINT_TRANSPORTS,
  PRINT_TRANSPORT_LABELS,
  type PrintDeviceRole,
  type PrintJobStatus,
  type PrintTransport,
} from "@restaurant/shared";
import { DEFAULT_BRIDGE_CONFIG, type BridgeConfigInput, type BridgeStatus } from "@ipc/ipc";
import { desktop, isDesktop } from "@/shared/bridge";
import { formatDateTime } from "@/shared/utils/date";
import { usePosStore } from "@/stores/pos.store";
import { printApi } from "../api/print.api";

const PROFILE_OPTIONS = [
  { id: "generic-escpos", label: "通用 ESC/POS（80mm）" },
  { id: "generic-escpos-58", label: "通用 ESC/POS（58mm）" },
  { id: "epson-tm-t88", label: "Epson TM-T88" },
  { id: "epson-tm-t20", label: "Epson TM-T20" },
  { id: "epson-tm-m30", label: "Epson TM-m30" },
  { id: "star-tsp650", label: "Star TSP650" },
  { id: "star-mc-print3", label: "Star mC-Print3" },
  { id: "star-tsp100", label: "Star TSP100" },
];

const posStore = usePosStore();
const bridgeStatus = ref<BridgeStatus | null>(null);
const form = ref<BridgeConfigInput>({
  ...DEFAULT_BRIDGE_CONFIG,
  secret: "",
});
const loading = ref(true);
const saving = ref(false);
const testing = ref(false);
const refreshing = ref(false);
const autoLaunch = ref(false);
const appVersion = ref("");
const updateVersion = ref("");
let unsubscribeStatus: (() => void) | null = null;
let unsubscribeUpdate: (() => void) | null = null;

function applyConfigToForm(config: BridgeStatus["config"]): void {
  const { hasSecret: _hasSecret, ...rest } = config;
  form.value = { ...rest, secret: "" };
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

const statusTone = computed(() => {
  const s = bridgeStatus.value;
  if (!s) return "bg-muted text-muted-foreground";
  if (!s.configured) return "bg-muted text-muted-foreground";
  if (s.deviceStatus === "NO_PAPER") return "bg-amber-100 text-amber-800";
  if (s.deviceStatus === "ERROR") return "bg-red-100 text-red-700";
  if (s.socketState === "CONNECTED" && s.deviceStatus === "ONLINE") return "bg-emerald-100 text-emerald-700";
  return "bg-amber-100 text-amber-800";
});

const statusText = computed(() => {
  const s = bridgeStatus.value;
  if (!s) return "读取中…";
  if (!s.configured) return "未绑定云端设备";
  const socketLabel =
    s.socketState === "CONNECTED"
      ? "云端已连接"
      : s.socketState === "CONNECTING"
        ? "连接中"
        : s.socketState === "RECONNECTING"
          ? "重连中"
          : "未连接";
  return `${socketLabel} · 打印机${PRINT_DEVICE_STATUS_LABELS[s.deviceStatus]}`;
});

async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    const payload: BridgeConfigInput = {
      ...form.value,
      serverUrl: form.value.serverUrl.trim(),
      deviceId: form.value.deviceId.trim(),
      deviceName: form.value.deviceName.trim(),
      address: form.value.address.trim(),
      profileId: form.value.profileId.trim(),
      encoding: form.value.encoding.trim() || "gb18030",
      ...(form.value.secret?.trim() ? { secret: form.value.secret.trim() } : { secret: undefined }),
    };
    const status = await desktop.bridge.saveConfig(payload);
    bridgeStatus.value = status;
    applyConfigToForm(status.config);
    toast.success(status.configured ? "打印桥配置已保存并重连" : "配置已保存，但尚未绑定设备凭证");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

async function testPrint() {
  if (testing.value) return;
  testing.value = true;
  try {
    const result = await desktop.bridge.testPrint();
    if (result.ok) toast.success("测试页已发送到打印机");
    else toast.error(result.error ?? "测试打印失败");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "测试打印失败");
  } finally {
    testing.value = false;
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
    toast.success("打印桥已重连");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "重连失败");
  }
}

async function toggleAutoLaunch() {
  try {
    autoLaunch.value = await desktop.app.setAutoLaunch(!autoLaunch.value);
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
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "安装更新失败");
  }
}

// ---------- 打印历史 / 人工补打 ----------
const jobsQuery = useQuery({
  queryKey: computed(() => ["print-jobs", posStore.storeId]),
  queryFn: () => printApi.jobs({ storeId: posStore.storeId, page: 1, pageSize: 10 }),
  enabled: computed(() => Boolean(posStore.storeId)),
  refetchInterval: 30_000,
});
const jobs = computed(() => jobsQuery.data.value?.list ?? []);
const reprintingId = ref<string | null>(null);

const jobStatusClass: Record<PrintJobStatus, string> = {
  PENDING: "bg-muted text-muted-foreground",
  SENT: "bg-blue-100 text-blue-700",
  PRINTED: "bg-emerald-100 text-emerald-700",
  FAILED: "bg-amber-100 text-amber-800",
  DEAD: "bg-red-100 text-red-700",
};

async function reprint(jobId: string) {
  reprintingId.value = jobId;
  try {
    await printApi.reprint(jobId);
    toast.success("已提交补打任务，新任务挂原单留痕");
    await jobsQuery.refetch();
  } catch {
    // 请求层统一提示
  } finally {
    reprintingId.value = null;
  }
}

function roleLabel(role: PrintDeviceRole) {
  return PRINT_DEVICE_ROLE_LABELS[role];
}
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between border-b bg-card px-5 py-3">
      <div>
        <h1 class="text-lg font-semibold">设置</h1>
        <p class="text-xs text-muted-foreground">
          本机硬件配置（打印机 / 打印桥 / 自动更新）· 商品与桌台在管理后台维护
        </p>
      </div>
      <span class="text-xs text-muted-foreground">版本 v{{ appVersion || "—" }}</span>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto p-5">
      <p v-if="!isDesktop" class="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
        当前在浏览器中调试，打印桥配置需在桌面客户端内使用。
      </p>

      <div class="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <!-- 左：打印桥配置 -->
        <section class="rounded-xl border bg-card p-5 xl:col-span-3">
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-base font-semibold">打印桥配置</h2>
            <span class="rounded-full px-3 py-1 text-xs font-medium" :class="statusTone">{{ statusText }}</span>
          </div>

          <p v-if="loading" class="py-10 text-center text-sm text-muted-foreground">读取本机配置…</p>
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
                <span class="text-xs text-muted-foreground">不带 /api/v1；设备凭证握手与打印任务均发往此地址</span>
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">设备 ID</span>
                <input v-model="form.deviceId" type="text" placeholder="后台注册打印设备后下发" class="h-10 rounded-lg border px-3" />
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">设备名称</span>
                <input v-model="form.deviceName" type="text" placeholder="如：后厨主机-热敏1" class="h-10 rounded-lg border px-3" />
              </label>
              <label class="col-span-2 flex flex-col gap-1 text-sm">
                <span class="font-medium">设备凭证（只写不读，加密落盘）</span>
                <input
                  v-model="form.secret"
                  type="password"
                  autocomplete="off"
                  :placeholder="bridgeStatus?.config.hasSecret ? '已保存，留空表示不修改' : '注册设备时一次性下发的凭证'"
                  class="h-10 rounded-lg border px-3"
                />
              </label>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">打印机角色</span>
                <select v-model="form.role" class="h-10 rounded-lg border bg-background px-3">
                  <option v-for="role in PRINT_DEVICE_ROLES" :key="role" :value="role">
                    {{ roleLabel(role) }}
                  </option>
                </select>
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">连接方式</span>
                <select v-model="form.transport" class="h-10 rounded-lg border bg-background px-3">
                  <option v-for="transport in PRINT_TRANSPORTS" :key="transport" :value="transport">
                    {{ PRINT_TRANSPORT_LABELS[transport as PrintTransport] }}
                  </option>
                </select>
              </label>
              <label class="col-span-2 flex flex-col gap-1 text-sm">
                <span class="font-medium">打印机地址</span>
                <input
                  v-model="form.address"
                  type="text"
                  :placeholder="
                    form.transport === 'NETWORK'
                      ? '192.168.1.50:9100'
                      : form.transport === 'USB'
                        ? '04b8:0202（留空自动选首台 USB 打印机）'
                        : 'COM3'
                  "
                  class="h-10 rounded-lg border px-3"
                />
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">纸宽</span>
                <select v-model.number="form.paperWidth" class="h-10 rounded-lg border bg-background px-3">
                  <option v-for="width in PRINT_PAPER_WIDTHS" :key="width" :value="width">{{ width }}mm</option>
                </select>
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">机型 Profile</span>
                <select v-model="form.profileId" class="h-10 rounded-lg border bg-background px-3">
                  <option value="">按纸宽自动（通用 ESC/POS）</option>
                  <option v-for="profile in PROFILE_OPTIONS" :key="profile.id" :value="profile.id">
                    {{ profile.label }}
                  </option>
                </select>
              </label>
              <label class="col-span-2 flex flex-col gap-1 text-sm">
                <span class="font-medium">文本编码</span>
                <input v-model="form.encoding" type="text" placeholder="gb18030" class="h-10 rounded-lg border px-3" />
                <span class="text-xs text-muted-foreground">中文热敏机默认 GB18030；乱码时先核对机型与编码</span>
              </label>
            </div>

            <div class="flex flex-wrap gap-2 pt-1">
              <button
                class="h-11 rounded-lg bg-primary px-6 text-sm font-semibold text-primary-foreground disabled:opacity-50"
                :disabled="saving"
                @click="save"
              >
                {{ saving ? "保存中…" : "保存并重连" }}
              </button>
              <button
                class="h-11 rounded-lg border px-4 text-sm hover:bg-muted disabled:opacity-50"
                :disabled="testing"
                @click="testPrint"
              >
                {{ testing ? "打印中…" : "测试打印" }}
              </button>
              <button class="h-11 rounded-lg border px-4 text-sm hover:bg-muted" @click="reconnect">
                重启打印桥
              </button>
            </div>
            <p class="text-xs text-muted-foreground">
              测试打印直接驱动本机打印机，不依赖云端；保存后打印桥使用设备凭证连接云端并自动补拉未确认任务。
            </p>
          </div>
        </section>

        <!-- 右：状态与本机选项 -->
        <div class="space-y-5 xl:col-span-2">
          <section class="rounded-xl border bg-card p-5">
            <div class="mb-3 flex items-center justify-between">
              <h2 class="text-base font-semibold">运行状态</h2>
              <button class="flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:bg-muted" @click="refreshStatus">
                <RefreshCw class="size-3.5" />
                探测
              </button>
            </div>
            <dl class="space-y-2 text-sm">
              <div class="flex justify-between">
                <dt class="text-muted-foreground">云端连接</dt>
                <dd class="font-medium">{{ bridgeStatus?.socketState ?? "—" }}</dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">打印机状态</dt>
                <dd class="font-medium">
                  {{ bridgeStatus ? PRINT_DEVICE_STATUS_LABELS[bridgeStatus.deviceStatus] : "—" }}
                </dd>
              </div>
              <div class="flex justify-between">
                <dt class="text-muted-foreground">缺纸 / 开盖</dt>
                <dd class="font-medium">
                  {{ bridgeStatus?.printer.paperOut ? "缺纸" : bridgeStatus?.printer.coverOpen ? "开盖" : "正常" }}
                </dd>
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
                <dt class="text-muted-foreground">最近心跳</dt>
                <dd class="font-medium">{{ formatDateTime(bridgeStatus?.lastHeartbeatAt ?? null) }}</dd>
              </div>
              <div v-if="bridgeStatus?.lastError" class="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                {{ bridgeStatus.lastError }}
              </div>
            </dl>
          </section>

          <section class="rounded-xl border bg-card p-5">
            <h2 class="mb-3 text-base font-semibold">本机选项</h2>
            <div class="space-y-3 text-sm">
              <label class="flex items-center justify-between">
                <span>开机自启并驻留托盘</span>
                <input type="checkbox" :checked="autoLaunch" class="size-5" @change="toggleAutoLaunch" />
              </label>
              <div class="flex items-center justify-between gap-2">
                <span>版本 v{{ appVersion || "—" }}</span>
                <button class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted" @click="checkUpdate">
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

        <!-- 打印历史 -->
        <section class="rounded-xl border bg-card p-5 xl:col-span-5">
          <div class="mb-3 flex items-center justify-between">
            <h2 class="text-base font-semibold">最近打印任务</h2>
            <button class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted" @click="jobsQuery.refetch()">
              刷新
            </button>
          </div>
          <p v-if="jobsQuery.isPending.value" class="py-6 text-center text-sm text-muted-foreground">加载中…</p>
          <p v-else-if="jobsQuery.isError.value" class="py-6 text-center text-sm text-muted-foreground">
            打印历史加载失败（需门店管理层权限与打印桥接口）
          </p>
          <p v-else-if="jobs.length === 0" class="py-6 text-center text-sm text-muted-foreground">暂无打印任务</p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b text-left text-xs text-muted-foreground">
                  <th class="py-2 font-medium">类型</th>
                  <th class="py-2 font-medium">业务单号</th>
                  <th class="py-2 font-medium">状态</th>
                  <th class="py-2 text-right font-medium">尝试</th>
                  <th class="py-2 font-medium">创建时间</th>
                  <th class="py-2 font-medium">打印时间</th>
                  <th class="py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="job in jobs" :key="job.id" class="border-b last:border-0">
                  <td class="py-2.5">{{ PRINT_JOB_TYPE_LABELS[job.jobType] }}</td>
                  <td class="py-2.5 text-xs text-muted-foreground">{{ job.refId }}</td>
                  <td class="py-2.5">
                    <span class="rounded px-2 py-0.5 text-xs font-medium" :class="jobStatusClass[job.status]">
                      {{ PRINT_JOB_STATUS_LABELS[job.status] }}
                    </span>
                  </td>
                  <td class="py-2.5 text-right tabular-nums">{{ job.attempts }}</td>
                  <td class="py-2.5 text-xs">{{ formatDateTime(job.createdAt) }}</td>
                  <td class="py-2.5 text-xs">{{ formatDateTime(job.printedAt) }}</td>
                  <td class="py-2.5 text-right">
                    <button
                      class="rounded-md border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
                      :disabled="reprintingId === job.id"
                      @click="reprint(job.id)"
                    >
                      {{ reprintingId === job.id ? "提交中…" : "补打" }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
