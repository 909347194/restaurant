/**
 * Electron 主进程 ↔ 渲染进程的 IPC 契约（白名单 channel + 具名方法）。
 * preload 只按本文件暴露具名方法，不透传任意 channel；主进程与渲染层共用同一份类型。
 */
import type { PermissionCode, RoleCode } from "@restaurant/shared";
import type { PrintAckResult } from "./print-contract";
import type { LocalPrinterBinding } from "./print-options";

export const IPC_CHANNELS = {
  appVersion: "app:version",
  appGetAutoLaunch: "app:get-auto-launch",
  appSetAutoLaunch: "app:set-auto-launch",
  windowMinimize: "window:minimize",
  windowToggleMaximize: "window:toggle-maximize",
  windowClose: "window:close",
  authCapture: "auth:capture",
  authRefresh: "auth:refresh",
  authClear: "auth:clear",
  authLogout: "auth:logout",
  authMarkLogin: "auth:mark-login",
  authGetLoginAt: "auth:get-login-at",
  /** 第二屏 KDS 用：从主进程取设备身份令牌与门店归属（渲染层不登录、不持有 refresh token） */
  authBootstrap: "auth:bootstrap",
  /** 打开/聚焦后厨第二屏窗口 */
  windowOpenKds: "window:open-kds",
  /** 打开/聚焦店长工作台独立窗口 */
  windowOpenManager: "window:open-manager",
  /** 关闭店长工作台独立窗口（只关自己，不影响收银主窗口） */
  windowCloseManager: "window:close-manager",
  bridgeStatus: "bridge:status",
  bridgeGetConfig: "bridge:config:get",
  bridgeSaveConfig: "bridge:config:save",
  bridgeTestPrint: "bridge:test-print",
  bridgeRefreshStatus: "bridge:refresh-status",
  bridgeReconnect: "bridge:reconnect",
  bridgeClearHistory: "bridge:history:clear",
  /** 渲染层同步收银台当前活动门店给打印桥（超管/多店账号切店后重新注册到新店） */
  bridgeSetStore: "bridge:store:set",
  bridgeStatusChanged: "bridge:status-changed",
  updaterCheck: "updater:check",
  updaterInstall: "updater:install",
  updaterDownloaded: "updater:downloaded",
  auditList: "audit:list",
  auditAppend: "audit:append",
  auditClear: "audit:clear",
} as const;

/**
 * 本机操作留痕条目（仅「本机硬件」类配置，不改变服务端数据）：
 * 主进程落盘（userData/local-audit.json），清缓存/重装不丢、渲染层无法直接改写文件；
 * 资金操作仍走服务端双人日志（operation_logs），不在此列。
 */
export interface LocalAuditEntry {
  /** ISO 时间戳 */
  at: string;
  /** 动作名，如「保存打印桥配置」 */
  action: string;
  /** 动作详情（脱敏：不留打印机地址等敏感字段） */
  detail: string;
  /** 操作人身份快照（姓名/工号） */
  operator: string;
  /** 操作所处门店（可选） */
  storeId?: string;
}

/** 追加留痕入参：时间由主进程补齐（客户端时间不可信） */
export type LocalAuditAppendInput = Omit<LocalAuditEntry, "at"> & { at?: string };

/** 打印桥本机配置（凭证不入配置：由主进程会话服务持有 refresh token） */
export interface BridgeConfig {
  /** 云端服务地址（不带 /api/v1），默认取构建期 VITE_API_BASE_URL */
  serverUrl: string;
  /** 本机客户端标识（首次启动生成 UUID，服务端用于打印客户端注册） */
  clientId: string;
  /** 本机绑定的云端打印机列表（按 code 匹配 print:task:dispatch） */
  printers: LocalPrinterBinding[];
}

export type BridgeConfigInput = BridgeConfig;

export type BridgeSocketState =
  | "DISCONNECTED"
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING"
  | "UNAUTHORIZED";

/** 单台本机打印机运行状态 */
export interface PrinterRuntimeStatus {
  code: string;
  name: string;
  online: boolean;
  paperOut: boolean;
  coverOpen: boolean;
  error: string | null;
  checkedAt: number | null;
}

/** 本机处理过的打印任务记录（主进程落盘，供设置页查看与排障） */
export interface PrintHistoryItem {
  taskNo: string;
  /** 打印机类型（FRONT / KITCHEN / LABEL） */
  kind: string;
  templateId: string;
  printerCode: string;
  result: PrintAckResult;
  reason: string | null;
  at: number;
}

export interface BridgeStatus {
  /** 已配置至少一台本机打印机 */
  configured: boolean;
  /** 已持有可用登录会话（打印桥靠当前登录员工的 refresh token 续期） */
  authenticated: boolean;
  socketState: BridgeSocketState;
  storeId: string | null;
  clientId: string;
  printers: PrinterRuntimeStatus[];
  pendingJobs: number;
  printedToday: number;
  lastJobAt: number | null;
  lastError: string | null;
  history: PrintHistoryItem[];
  config: BridgeConfig;
}

export interface TestPrintResult {
  ok: boolean;
  error?: string;
}

export interface UpdateInfo {
  version: string;
}

/**
 * 续期结果分级：
 * - ok：拿到新 access token；
 * - expired：会话确已失效（服务端 401 / Cookie 被清除），应回登录页；
 * - transient：网络异常 / 超时 / 429 / 5xx 等瞬时故障，登录态仍保留，提示用户稍后重试即可。
 */
export type AuthRefreshReason = "ok" | "expired" | "transient";

export interface AuthRefreshResult {
  token: string | null;
  reason: AuthRefreshReason;
}

/**
 * 设备身份（独立窗口用）：主进程会话服务的身份快照。
 * 与 electron/services/auth-session.ts 的 AuthIdentity 结构一致；这里独立声明避免渲染层依赖主进程模块。
 * 角色与权限码随短期凭证下发，供独立窗口做身份自检（如店长工作台要求店长 + 门店菜品维护权限）。
 */
export interface DeviceIdentity {
  /** 门店归属；总部账号为 null（KDS 第二屏要求本店身份，null 时不展示工单） */
  storeId: string | null;
  name: string;
  employeeNo: string;
  roles: RoleCode[];
  permissions: PermissionCode[];
}

/** 独立窗口引导结果：主进程签发的短期 access token + 设备身份（含角色/权限码） */
export interface AuthBootstrapResult {
  token: string | null;
  identity: DeviceIdentity | null;
}

/** preload 暴露到 window.posDesktop 的 API（渲染层唯一可用的原生能力） */
export interface DesktopApi {
  version: () => Promise<string>;
  auth: {
    /** 登录成功后调用：从会话 Cookie 罐抓取 refresh token 交主进程加密保管 */
    capture: () => Promise<boolean>;
    /** 用主进程保管的 refresh token 换新 access token（单飞 + 轮换落盘 + 瞬时故障退避重试） */
    refresh: () => Promise<AuthRefreshResult>;
    /** 登出时清理会话（打印桥随之停止） */
    clear: () => Promise<void>;
    /** 退出登录：主进程带 Cookie 调服务端 /auth/logout 吊销 refresh token，再清本地会话与 loginAt */
    logout: () => Promise<void>;
    /** 登录成功时记录登录时间（主进程 userData 落盘，重启不重置 16 小时会话时钟）；解锁不调用 */
    markLogin: () => Promise<void>;
    /** 读取最近一次登录时间（毫秒时间戳）；无记录返回 null */
    getLoginAt: () => Promise<number | null>;
    /** 第二屏 KDS 引导：取主进程签发的 access token 与门店身份（不 exposing refresh token） */
    bootstrap: () => Promise<AuthBootstrapResult>;
  };
  bridge: {
    status: () => Promise<BridgeStatus>;
    getConfig: () => Promise<BridgeConfig>;
    saveConfig: (config: BridgeConfigInput) => Promise<BridgeStatus>;
    testPrint: (printerCode?: string) => Promise<TestPrintResult>;
    refreshStatus: () => Promise<BridgeStatus>;
    reconnect: () => Promise<BridgeStatus>;
    clearHistory: () => Promise<BridgeStatus>;
    /** 同步当前收银门店（null = 未选门店/已登出），打印桥按此门店注册与拉取 PENDING */
    setStore: (storeId: string | null) => Promise<BridgeStatus>;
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
  /** 本机操作留痕（主进程落盘，清缓存/重装不丢；返回均为新→旧） */
  audit: {
    list: () => Promise<LocalAuditEntry[]>;
    append: (entry: LocalAuditAppendInput) => Promise<LocalAuditEntry[]>;
    clear: (operator: string) => Promise<LocalAuditEntry[]>;
  };
  window: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    close: () => Promise<void>;
    /** 打开/聚焦后厨第二屏（KDS）：复用本机设备身份，后厨无需登录 */
    openKds: () => Promise<void>;
    /** 打开/聚焦店长工作台独立窗口：要求店长角色 + 门店菜品维护权限 */
    openManager: () => Promise<void>;
    /** 关闭店长工作台独立窗口（只关自己） */
    closeManager: () => Promise<void>;
  };
}

/** 默认打印桥配置（主进程与渲染层共用，避免两处默认值漂移） */
export const DEFAULT_BRIDGE_CONFIG: BridgeConfig = {
  serverUrl: "http://localhost:3000",
  clientId: "",
  printers: [],
};
