/**
 * Preload：contextBridge 白名单 IPC。
 * 只暴露具名方法，不透传任意 channel；渲染层拿不到 ipcRenderer / Node 能力。
 * 注意：sandbox:true 下 preload 必须是 CJS（electron-vite 已配置为 preload.cjs）。
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  AuthBootstrapResult,
  AuthRefreshResult,
  BridgeConfig,
  BridgeConfigInput,
  BridgeStatus,
  DesktopApi,
  LocalAuditAppendInput,
  LocalAuditEntry,
  TestPrintResult,
  UpdateInfo,
} from "@ipc/ipc";
import { IPC_CHANNELS } from "@ipc/ipc";

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: DesktopApi = {
  version: () => ipcRenderer.invoke(IPC_CHANNELS.appVersion) as Promise<string>,
  auth: {
    capture: () => ipcRenderer.invoke(IPC_CHANNELS.authCapture) as Promise<boolean>,
    refresh: () => ipcRenderer.invoke(IPC_CHANNELS.authRefresh) as Promise<AuthRefreshResult>,
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.authClear) as Promise<void>,
    logout: () => ipcRenderer.invoke(IPC_CHANNELS.authLogout) as Promise<void>,
    markLogin: () => ipcRenderer.invoke(IPC_CHANNELS.authMarkLogin) as Promise<void>,
    getLoginAt: () => ipcRenderer.invoke(IPC_CHANNELS.authGetLoginAt) as Promise<number | null>,
    bootstrap: () => ipcRenderer.invoke(IPC_CHANNELS.authBootstrap) as Promise<AuthBootstrapResult>,
  },
  bridge: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.bridgeStatus) as Promise<BridgeStatus>,
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.bridgeGetConfig) as Promise<BridgeConfig>,
    saveConfig: (config: BridgeConfigInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.bridgeSaveConfig, config) as Promise<BridgeStatus>,
    testPrint: (printerCode?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.bridgeTestPrint, printerCode) as Promise<TestPrintResult>,
    refreshStatus: () => ipcRenderer.invoke(IPC_CHANNELS.bridgeRefreshStatus) as Promise<BridgeStatus>,
    reconnect: () => ipcRenderer.invoke(IPC_CHANNELS.bridgeReconnect) as Promise<BridgeStatus>,
    clearHistory: () => ipcRenderer.invoke(IPC_CHANNELS.bridgeClearHistory) as Promise<BridgeStatus>,
    setStore: (storeId: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.bridgeSetStore, storeId) as Promise<BridgeStatus>,
    onStatus: (listener) => subscribe<BridgeStatus>(IPC_CHANNELS.bridgeStatusChanged, listener),
  },
  app: {
    getAutoLaunch: () => ipcRenderer.invoke(IPC_CHANNELS.appGetAutoLaunch) as Promise<boolean>,
    setAutoLaunch: (enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.appSetAutoLaunch, enabled) as Promise<boolean>,
  },
  updater: {
    check: () =>
      ipcRenderer.invoke(IPC_CHANNELS.updaterCheck) as Promise<{
        available: boolean;
        version?: string;
      }>,
    install: () => ipcRenderer.invoke(IPC_CHANNELS.updaterInstall) as Promise<void>,
    onUpdate: (listener) => subscribe<UpdateInfo>(IPC_CHANNELS.updaterDownloaded, listener),
  },
  window: {
    minimize: () => ipcRenderer.invoke(IPC_CHANNELS.windowMinimize) as Promise<void>,
    toggleMaximize: () => ipcRenderer.invoke(IPC_CHANNELS.windowToggleMaximize) as Promise<void>,
    close: () => ipcRenderer.invoke(IPC_CHANNELS.windowClose) as Promise<void>,
    openKds: () => ipcRenderer.invoke(IPC_CHANNELS.windowOpenKds) as Promise<void>,
    openManager: () => ipcRenderer.invoke(IPC_CHANNELS.windowOpenManager) as Promise<void>,
    closeManager: () => ipcRenderer.invoke(IPC_CHANNELS.windowCloseManager) as Promise<void>,
  },
  audit: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.auditList) as Promise<LocalAuditEntry[]>,
    append: (entry: LocalAuditAppendInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.auditAppend, entry) as Promise<LocalAuditEntry[]>,
    clear: (operator: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.auditClear, operator) as Promise<LocalAuditEntry[]>,
  },
};

contextBridge.exposeInMainWorld("posDesktop", api);
