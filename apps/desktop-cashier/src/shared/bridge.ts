/**
 * 桌面原生能力访问层：
 * 在 Electron 中走 preload 暴露的 window.posDesktop；
 * 在纯浏览器里打开渲染层（vite dev 调试）时降级为只读空实现，页面不崩。
 */
import {
  DEFAULT_BRIDGE_CONFIG,
  type AuthRefreshResult,
  type BridgeConfig,
  type BridgeConfigInput,
  type BridgeStatus,
  type DesktopApi,
  type TestPrintResult,
} from "@ipc/ipc";
import { appendLocalAudit, clearLocalAudit, listLocalAudit } from "./utils/local-audit";

const offlineStatus: BridgeStatus = {
  configured: false,
  authenticated: false,
  socketState: "DISCONNECTED",
  storeId: null,
  clientId: "",
  printers: [],
  pendingJobs: 0,
  printedToday: 0,
  lastJobAt: null,
  lastError: null,
  history: [],
  config: { ...DEFAULT_BRIDGE_CONFIG },
};

const browserFallback: DesktopApi = {
  version: async () => "browser-dev",
  auth: {
    capture: async () => false,
    // 纯浏览器调试没有主进程会话：续期必然失败，按「会话失效」返回
    refresh: async (): Promise<AuthRefreshResult> => ({ token: null, reason: "expired" }),
    clear: async () => undefined,
    logout: async () => undefined,
    markLogin: async () => undefined,
    getLoginAt: async () => null,
    // 纯浏览器调试没有主进程会话：第二屏引导必然失败，页面据此提示需在桌面端使用
    bootstrap: async () => ({ token: null, identity: null }),
  },
  bridge: {
    status: async () => offlineStatus,
    getConfig: async () => ({ ...DEFAULT_BRIDGE_CONFIG }) as BridgeConfig,
    saveConfig: async (_config: BridgeConfigInput) => offlineStatus,
    testPrint: async (): Promise<TestPrintResult> => ({
      ok: false,
      error: "当前不在桌面客户端内，无法测试打印机",
    }),
    refreshStatus: async () => offlineStatus,
    reconnect: async () => offlineStatus,
    clearHistory: async () => offlineStatus,
    setStore: async () => offlineStatus,
    onStatus: () => () => undefined,
  },
  app: {
    getAutoLaunch: async () => false,
    setAutoLaunch: async (enabled: boolean) => enabled,
  },
  updater: {
    check: async () => ({ available: false }),
    install: async () => undefined,
    onUpdate: () => () => undefined,
  },
  window: {
    minimize: async () => undefined,
    toggleMaximize: async () => undefined,
    close: async () => undefined,
    openKds: async () => undefined,
    openManager: async () => undefined,
    closeManager: async () => undefined,
  },
  audit: {
    list: () => listLocalAudit(),
    append: (entry) => appendLocalAudit(entry),
    clear: (operator) => clearLocalAudit(operator),
  },
};

export const isDesktop = typeof window !== "undefined" && Boolean(window.posDesktop);

export const desktop: DesktopApi = window.posDesktop ?? browserFallback;
