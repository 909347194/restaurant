/**
 * 桌面原生能力访问层：
 * 在 Electron 中走 preload 暴露的 window.posDesktop；
 * 在纯浏览器里打开渲染层（vite dev 调试）时降级为只读空实现，页面不崩。
 */
import {
  DEFAULT_BRIDGE_CONFIG,
  type BridgeConfig,
  type BridgeConfigInput,
  type BridgeStatus,
  type DesktopApi,
  type TestPrintResult,
} from "@ipc/ipc";

const offlineStatus: BridgeStatus = {
  configured: false,
  socketState: "DISCONNECTED",
  deviceStatus: "OFFLINE",
  printer: { online: false, paperOut: false, coverOpen: false, error: null, checkedAt: null },
  pendingJobs: 0,
  printedToday: 0,
  lastHeartbeatAt: null,
  lastJobAt: null,
  lastError: null,
  config: { ...DEFAULT_BRIDGE_CONFIG },
};

const browserFallback: DesktopApi = {
  version: async () => "browser-dev",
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
  },
};

export const isDesktop = typeof window !== "undefined" && Boolean(window.posDesktop);

export const desktop: DesktopApi = window.posDesktop ?? browserFallback;
