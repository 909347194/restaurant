/**
 * Electron 主进程 ↔ 渲染进程的 IPC 契约（白名单 channel + 具名方法）。
 * preload 只按本文件暴露具名方法，不透传任意 channel；主进程与渲染层共用同一份类型。
 */
import type { PrintDeviceRole, PrintDeviceStatus, PrintPayload, PrintTransport } from "@restaurant/shared";

export const IPC_CHANNELS = {
  appVersion: "app:version",
  appGetAutoLaunch: "app:get-auto-launch",
  appSetAutoLaunch: "app:set-auto-launch",
  windowMinimize: "window:minimize",
  windowToggleMaximize: "window:toggle-maximize",
  windowClose: "window:close",
  bridgeStatus: "bridge:status",
  bridgeGetConfig: "bridge:config:get",
  bridgeSaveConfig: "bridge:config:save",
  bridgeTestPrint: "bridge:test-print",
  bridgeRefreshStatus: "bridge:refresh-status",
  bridgeReconnect: "bridge:reconnect",
  bridgeStatusChanged: "bridge:status-changed",
  updaterCheck: "updater:check",
  updaterInstall: "updater:install",
  updaterDownloaded: "updater:downloaded",
} as const;

/** 打印桥本机配置（渲染层可读写；设备凭证只写不读） */
export interface BridgeConfig {
  /** 云端服务地址，如 https://pos.example.com（不带 /api/v1） */
  serverUrl: string;
  /** 云端注册的打印设备 ID */
  deviceId: string;
  deviceName: string;
  role: PrintDeviceRole;
  transport: PrintTransport;
  /** 网口 IP[:port] / USB vid:pid（可空=首台） / 串口 COM3 */
  address: string;
  paperWidth: 58 | 80;
  /** retail-print-kit profile id，空则按纸宽取 generic */
  profileId: string;
  /** 文本编码，默认 GB18030（中文热敏机实测项） */
  encoding: string;
  /** 是否已保存设备凭证（凭证本身不回传渲染层） */
  hasSecret: boolean;
}

/** 保存配置入参：secret 留空表示不修改已保存的凭证 */
export interface BridgeConfigInput extends Omit<BridgeConfig, "hasSecret"> {
  secret?: string;
}

export type BridgeSocketState = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECONNECTING";

/** 本机打印机硬件状态（在线/缺纸/开盖/错误） */
export interface LocalPrinterStatus {
  online: boolean;
  paperOut: boolean;
  coverOpen: boolean;
  error: string | null;
  checkedAt: number | null;
}

export interface BridgeStatus {
  configured: boolean;
  socketState: BridgeSocketState;
  deviceStatus: PrintDeviceStatus;
  printer: LocalPrinterStatus;
  pendingJobs: number;
  printedToday: number;
  lastHeartbeatAt: number | null;
  lastJobAt: number | null;
  lastError: string | null;
  config: BridgeConfig;
}

export interface TestPrintResult {
  ok: boolean;
  error?: string;
}

export interface UpdateInfo {
  version: string;
}

/** preload 暴露到 window.posDesktop 的 API（渲染层唯一可用的原生能力） */
export interface DesktopApi {
  version: () => Promise<string>;
  bridge: {
    status: () => Promise<BridgeStatus>;
    getConfig: () => Promise<BridgeConfig>;
    saveConfig: (config: BridgeConfigInput) => Promise<BridgeStatus>;
    testPrint: (payload?: PrintPayload) => Promise<TestPrintResult>;
    refreshStatus: () => Promise<BridgeStatus>;
    reconnect: () => Promise<BridgeStatus>;
    onStatus: (listener: (status: BridgeStatus) => void) => () => void;
  };
  app: {
    getAutoLaunch: () => Promise<boolean>;
    setAutoLaunch: (enabled: boolean) => Promise<boolean>;
  };
  updater: {
    check: () => Promise<{ available: boolean; version?: string }>;
    install: () => Promise<void>;
    onUpdate: (listener: (info: UpdateInfo) => void) => () => void;
  };
  window: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    close: () => Promise<void>;
  };
}

/** 默认打印桥配置（主进程与渲染层共用，避免两处默认值漂移） */
export const DEFAULT_BRIDGE_CONFIG: BridgeConfig = {
  serverUrl: "http://localhost:3000",
  deviceId: "",
  deviceName: "",
  role: "KOT",
  transport: "NETWORK",
  address: "",
  paperWidth: 80,
  profileId: "generic-escpos",
  encoding: "gb18030",
  hasSecret: false,
};
