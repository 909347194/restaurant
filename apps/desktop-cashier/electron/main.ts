/**
 * Electron 主进程入口：
 * - 窗口 / 托盘驻留 / 开机自启 / 窗口状态记忆 / 防息屏；
 * - 安全基线：contextIsolation + sandbox + nodeIntegration:false + 白名单 IPC（含来源校验）
 *   + 生产 CSP + 禁新窗口/禁导航/禁权限申请 + 生产禁用 DevTools；
 * - 打包后经自定义协议 app://pos 加载渲染层（替代 file://，避免资源路径与跨站 Cookie 问题）；
 * - 会话：主进程持有 refresh token（webRequest 捕获 Set-Cookie + Cookie 罐兜底 + 单飞刷新）；
 * - 打印桥：常驻主进程，随登录会话自动连接云端，登出/失效自动停止。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from "electron";
import log from "electron-log/main";
import { API_VERSION } from "@restaurant/shared";
import {
  IPC_CHANNELS,
  type BridgeConfigInput,
  type BridgeStatus,
} from "@ipc/ipc";
import { normalizeBridgeConfig } from "./print-bridge/config";
import { PrintBridge } from "./print-bridge";
import { pickKdsPlacement } from "./kds-window";
import { WORKBENCH_TITLES, checkManagerWindowAccess } from "@ipc/manager-gate";
import { AuthSession } from "./services/auth-session";
import { BridgeConfigStore } from "./services/config-store";
import { LocalAuditStore } from "./services/local-audit-store";
import { checkForUpdatesNow, installUpdateNow, setupUpdater } from "./services/updater";

declare const __API_BASE_URL__: string;

const APP_SCHEME = "app";
const APP_HOST = "pos";
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let kdsWindow: BrowserWindow | null = null;
let managerWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let bridge: PrintBridge | null = null;
let authSession: AuthSession | null = null;
let localAudit: LocalAuditStore | null = null;
let isQuitting = false;
let displaySleepBlockerId: number | null = null;
let rendererUrl = APP_ORIGIN;

// 自定义协议必须在 app ready 之前声明为 secure/standard，渲染层才能拿到安全上下文与 fetch
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

process.on("unhandledRejection", (reason) => {
  log.error("[main] unhandledRejection", reason);
});
process.on("uncaughtException", (err) => {
  log.error("[main] uncaughtException", err);
});

function resolveAsset(fileName: string): string {
  const packaged = join(process.resourcesPath, fileName);
  if (app.isPackaged && existsSync(packaged)) return packaged;
  const dev = join(__dirname, "../resources", fileName);
  if (existsSync(dev)) return dev;
  return join(process.resourcesPath, fileName);
}

// ---------- 窗口状态持久化 ----------

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

const DEFAULT_WINDOW_STATE: WindowState = { width: 1440, height: 900, maximized: false };

function windowStatePath(): string {
  return join(app.getPath("userData"), "window-state.json");
}

function loadWindowState(): WindowState {
  try {
    if (!existsSync(windowStatePath())) return { ...DEFAULT_WINDOW_STATE };
    const parsed = JSON.parse(readFileSync(windowStatePath(), "utf8")) as Partial<WindowState>;
    const width = Number(parsed.width);
    const height = Number(parsed.height);
    const state: WindowState = {
      width: Number.isFinite(width) && width >= 1280 ? width : DEFAULT_WINDOW_STATE.width,
      height: Number.isFinite(height) && height >= 800 ? height : DEFAULT_WINDOW_STATE.height,
      maximized: Boolean(parsed.maximized),
    };
    if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      // 外接屏拔掉后旧坐标可能落在屏幕外：必须判断与现有显示器是否相交，否则窗口“消失”
      const visible = screen.getAllDisplays().some((display) => {
        const area = display.workArea;
        return (
          parsed.x! < area.x + area.width &&
          parsed.x! + state.width > area.x &&
          parsed.y! < area.y + area.height &&
          parsed.y! + state.height > area.y
        );
      });
      if (visible) {
        state.x = parsed.x;
        state.y = parsed.y;
      }
    }
    return state;
  } catch {
    return { ...DEFAULT_WINDOW_STATE };
  }
}

function saveWindowState(win: BrowserWindow): void {
  try {
    const bounds = win.getNormalBounds();
    const state: WindowState = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: win.isMaximized(),
    };
    writeFileSync(windowStatePath(), JSON.stringify(state, null, 2), "utf8");
  } catch {
    // 状态落盘失败不影响使用
  }
}

// ---------- CSP 与自定义协议 ----------

/** 生产 CSP：只允许自身资源与配置的 API 域名，禁 eval/内联脚本 */
function buildCsp(): string {
  const apiOrigin = safeOrigin(__API_BASE_URL__);
  const connect = ["'self'", "ws:", "wss:"];
  if (apiOrigin) {
    connect.push(apiOrigin, apiOrigin.replace(/^http/, "ws"));
  } else {
    connect.push("http:", "https:");
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${Array.from(new Set(connect)).join(" ")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
  ].join("; ");
}

function safeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

const MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
});

function registerAppProtocol(): void {
  const distDir = normalize(join(__dirname, "../dist"));
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== APP_HOST) return new Response("Not Found", { status: 404 });
      let pathname = decodeURIComponent(url.pathname);
      if (!pathname || pathname === "/") pathname = "/index.html";
      const filePath = normalize(join(distDir, pathname));
      // 防目录穿越：解析后的路径必须仍在 dist 目录内
      if (filePath !== distDir && !filePath.startsWith(distDir + sep)) {
        return new Response("Forbidden", { status: 403 });
      }
      const data = await readFile(filePath);
      const contentType = MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
      return new Response(data, { headers: { "content-type": contentType } });
    } catch {
      return new Response("Not Found", { status: 404 });
    }
  });
}

// ---------- 主窗口 ----------

function isTrustedUrl(url: string): boolean {
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (isDev && devUrl && url.startsWith(devUrl)) return true;
  return url.startsWith(`${APP_ORIGIN}/`) || url === APP_ORIGIN;
}

function createMainWindow(): BrowserWindow {
  const state = loadWindowState();
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 1280,
    minHeight: 800,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#f7f8fa",
    title: "餐饮收银台",
    icon: resolveAsset("icon.png"),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      // 收银台窗口最小化/隐藏到托盘时，时钟、锁屏、轮询定时器不能被节流
      backgroundThrottling: false,
      devTools: isDev,
    },
  });

  if (state.maximized) win.maximize();

  win.once("ready-to-show", () => {
    if (!process.argv.includes("--hidden")) win.show();
  });

  // 托盘驻留：关闭窗口只隐藏，不退出（门店常开电脑持续打印）
  win.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      saveWindowState(win);
      win.hide();
    }
  });

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!win.isDestroyed()) saveWindowState(win);
    }, 500);
  };
  win.on("resize", scheduleSave);
  win.on("move", scheduleSave);
  win.on("maximize", scheduleSave);
  win.on("unmaximize", scheduleSave);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });

  win.webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  win.webContents.on("unresponsive", () => {
    log.warn("[main] 渲染进程无响应");
  });

  if (isDev && process.env["ELECTRON_RENDERER_URL"]) {
    rendererUrl = process.env["ELECTRON_RENDERER_URL"];
    void win.loadURL(rendererUrl);
  } else {
    rendererUrl = `${APP_ORIGIN}/index.html`;
    void win.loadURL(rendererUrl);
  }

  return win;
}

function showMainWindow(): void {
  if (!mainWindow) {
    mainWindow = createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---------- 后厨第二屏（KDS） ----------

/**
 * 打开/聚焦后厨第二屏：复用主进程设备身份（门店员工 access token + 门店归属），后厨无需登录。
 * 选屏策略见 kds-window.ts：优先外接显示器，没接外接屏则退回主屏全屏。
 * 第二屏不持有 refresh token：token 过期由渲染层经 auth:bootstrap 再取一次短期凭证。
 */
async function openKdsWindow(): Promise<void> {
  if (kdsWindow && !kdsWindow.isDestroyed()) {
    if (kdsWindow.isMinimized()) kdsWindow.restore();
    kdsWindow.show();
    kdsWindow.focus();
    return;
  }

  const token = await authSession?.getAccessToken();
  const identity = await authSession?.getIdentity();
  if (!token || !identity?.storeId) {
    throw new Error("请先在收银台用门店工号登录，再打开后厨第二屏");
  }

  const placement = pickKdsPlacement(screen.getAllDisplays());
  const win = new BrowserWindow({
    width: placement?.width ?? 1920,
    height: placement?.height ?? 1080,
    ...(placement ? { x: placement.x, y: placement.y } : {}),
    fullscreen: placement?.fullscreen ?? true,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: "#09090b",
    title: "后厨大屏",
    icon: resolveAsset("icon.png"),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      // 后厨看板常驻显示，不允许后台节流打断实时刷新
      backgroundThrottling: false,
      devTools: isDev,
    },
  });
  kdsWindow = win;

  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on("closed", () => {
    kdsWindow = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());

  // hash 路由：dev 走 Vite dev server，打包走 app://pos/index.html，两者同为 #/kds
  await win.loadURL(`${rendererUrl}#/kds`);
}

// ---------- 门店工作台（店长工作台 / 厨师长工作台）独立窗口 ----------

/**
 * 打开/聚焦门店工作台：与收银主窗口平级的独立 BrowserWindow，共用主进程设备身份。
 * 准入校验（门店 / 门店管理层角色：店长·经理·厨师长·副厨师长 / 至少一项可用权限），
 * 任一不满足直接拒绝并给出可读原因；标题按身份区分「店长工作台」/「厨师长工作台」；
 * 渲染层不再依赖主窗口的 PosLayout 与 Pinia 会话，凭证由 auth:bootstrap 注入。
 * 登出/会话清除时主动关闭，避免残留上一账号的本店经营数据。
 */
async function openManagerWindow(): Promise<void> {
  if (managerWindow && !managerWindow.isDestroyed()) {
    if (managerWindow.isMinimized()) managerWindow.restore();
    managerWindow.show();
    managerWindow.focus();
    return;
  }

  const token = (await authSession?.getAccessToken()) ?? null;
  const identity = (await authSession?.getIdentity()) ?? null;
  const gate = checkManagerWindowAccess(token, identity);
  if (!gate.ok) throw new Error(gate.reason);

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: "#f7f8fa",
    title: WORKBENCH_TITLES[gate.workbench],
    icon: resolveAsset("icon.png"),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: isDev,
    },
  });
  managerWindow = win;

  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on("closed", () => {
    managerWindow = null;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());

  // hash 路由：dev 走 Vite dev server，打包走 app://pos/index.html，两者同为 #/manager-workbench
  await win.loadURL(`${rendererUrl}#/manager-workbench`);
}

/** 会话结束（登出/失效）时关闭独立窗口，避免残留上一账号的本店数据 */
function closeManagerWindow(): void {
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.close();
  managerWindow = null;
}

// ---------- 托盘 ----------

function bridgeTrayLabel(status: BridgeStatus | null): string {
  if (!status) return "打印桥：启动中";
  if (!status.configured) return "打印桥：未绑定打印机";
  if (!status.authenticated) return "打印桥：等待登录";
  const socket = status.socketState === "CONNECTED" ? "已连接" : "未连接";
  const printer = status.printers.some((p) => p.paperOut)
    ? "缺纸"
    : status.printers.every((p) => p.online)
      ? "在线"
      : "离线/异常";
  return `打印桥：${socket} / 打印机：${printer}`;
}

function updateTrayMenu(): void {
  if (!tray) return;
  const status = bridge?.getStatus() ?? null;
  tray.setToolTip(`餐饮收银台 · ${bridgeTrayLabel(status)}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开收银台", click: showMainWindow },
      {
        label: "打开后厨大屏",
        click: () => {
          void openKdsWindow().catch((err: unknown) => {
            log.warn("[main] 打开后厨第二屏失败", err);
          });
        },
      },
      {
        label: "门店工作台（店长 / 厨师长）",
        click: () => {
          void openManagerWindow().catch((err: unknown) => {
            const message = err instanceof Error ? err.message : "打不开门店工作台";
            log.warn("[main] 打不开门店工作台", message);
            void dialog.showMessageBox({
              type: "warning",
              title: "门店工作台",
              message,
            });
          });
        },
      },
      { label: bridgeTrayLabel(status), enabled: false },
      { type: "separator" },
      {
        label: "重启打印桥",
        click: () => {
          void bridge?.reconnect();
        },
      },
      {
        label: "退出",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray(): void {
  const iconPath = resolveAsset("tray.png");
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image.isEmpty() ? nativeImage.createFromPath(resolveAsset("icon.png")) : image);
  updateTrayMenu();
  tray.on("click", showMainWindow);
  tray.on("double-click", showMainWindow);
}

// ---------- 配置入参校验 ----------

function sanitizeBridgeInput(raw: unknown): BridgeConfigInput {
  if (!raw || typeof raw !== "object") throw new Error("配置格式不合法");
  const input = raw as Record<string, unknown>;
  const serverUrl = typeof input.serverUrl === "string" ? input.serverUrl.trim() : "";
  if (!/^https?:\/\/[^\s]+$/i.test(serverUrl)) throw new Error("云端服务地址须为 http(s) 地址");
  const printers = Array.isArray(input.printers) ? input.printers : [];
  if (printers.length > 20) throw new Error("打印机数量过多");
  const normalized = normalizeBridgeConfig({
    serverUrl,
    clientId: typeof input.clientId === "string" ? input.clientId : "",
    printers: printers as BridgeConfigInput["printers"],
  });
  if (normalized.printers.length !== printers.length) {
    throw new Error("打印机绑定不合法：设备编码不能为空或重复");
  }
  return normalized;
}

/** 本机留痕入参清洗：只接受字符串字段，长度截断（存储层还会再 clamp 一次） */
function sanitizeAuditInput(raw: unknown): {
  action: string;
  detail: string;
  operator: string;
  storeId?: string;
} {
  if (!raw || typeof raw !== "object") throw new Error("留痕入参不合法");
  const input = raw as Record<string, unknown>;
  return {
    action: typeof input.action === "string" ? input.action : "",
    detail: typeof input.detail === "string" ? input.detail : "",
    operator: typeof input.operator === "string" ? input.operator : "",
    ...(typeof input.storeId === "string" ? { storeId: input.storeId } : {}),
  };
}

function getAutoLaunch(): boolean {
  return app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin;
}

function setAutoLaunch(enabled: boolean): boolean {
  if (isDev) return getAutoLaunch();
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.execPath,
    args: ["--hidden"],
  });
  return getAutoLaunch();
}

// ---------- IPC ----------

function registerIpcHandlers(): void {
  const requireBridge = (): PrintBridge => {
    if (!bridge) throw new Error("打印桥尚未启动");
    return bridge;
  };
  const requireAuth = (): AuthSession => {
    if (!authSession) throw new Error("会话服务尚未启动");
    return authSession;
  };
  const requireAudit = (): LocalAuditStore => {
    if (!localAudit) throw new Error("本机留痕服务尚未启动");
    return localAudit;
  };

  /** 白名单 IPC 再加一层来源校验：只接受本应用渲染层调用 */
  const handle = <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => T) => {
    ipcMain.handle(channel, (event, ...args) => {
      const senderUrl = event.senderFrame?.url ?? "";
      if (!isTrustedUrl(senderUrl)) {
        log.warn(`[ipc] 拒绝非法来源调用 ${channel}: ${senderUrl}`);
        throw new Error("非法调用来源");
      }
      return handler(event, ...args);
    });
  };

  handle(IPC_CHANNELS.appVersion, () => app.getVersion());
  handle(IPC_CHANNELS.appGetAutoLaunch, () => getAutoLaunch());
  handle(IPC_CHANNELS.appSetAutoLaunch, (_e, enabled) => setAutoLaunch(Boolean(enabled)));

  handle(IPC_CHANNELS.windowMinimize, () => mainWindow?.minimize());
  handle(IPC_CHANNELS.windowToggleMaximize, () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  handle(IPC_CHANNELS.windowClose, () => mainWindow?.close());

  handle(IPC_CHANNELS.authCapture, () => requireAuth().captureFromCookieJar());
  handle(IPC_CHANNELS.authRefresh, () => requireAuth().refresh());
  handle(IPC_CHANNELS.authClear, () => {
    requireAuth().clear();
    closeManagerWindow();
  });
  handle(IPC_CHANNELS.authLogout, async () => {
    await requireAuth().logout();
    closeManagerWindow();
  });
  handle(IPC_CHANNELS.authMarkLogin, () => {
    requireAuth().markLogin();
  });
  handle(IPC_CHANNELS.authGetLoginAt, () => requireAuth().getLoginAt());
  // 独立窗口引导：只把短期 access token 与设备身份（含角色/权限码）交给渲染层，不暴露 refresh token
  handle(IPC_CHANNELS.authBootstrap, async () => {
    const token = await requireAuth().getAccessToken();
    const identity = await requireAuth().getIdentity();
    return {
      token,
      identity: identity
        ? {
            storeId: identity.storeId,
            name: identity.name,
            employeeNo: identity.employeeNo,
            roles: identity.roles,
            permissions: identity.permissions,
          }
        : null,
    };
  });

  handle(IPC_CHANNELS.windowOpenKds, () => openKdsWindow());
  handle(IPC_CHANNELS.windowOpenManager, () => openManagerWindow());
  handle(IPC_CHANNELS.windowCloseManager, () => closeManagerWindow());

  handle(IPC_CHANNELS.bridgeStatus, () => requireBridge().getStatus());
  handle(IPC_CHANNELS.bridgeGetConfig, () => requireBridge().getConfig());
  handle(IPC_CHANNELS.bridgeSaveConfig, (_e, input) =>
    requireBridge().saveConfig(sanitizeBridgeInput(input)),
  );
  handle(IPC_CHANNELS.bridgeTestPrint, (_e, printerCode) =>
    requireBridge().testPrint(typeof printerCode === "string" ? printerCode : undefined),
  );
  handle(IPC_CHANNELS.bridgeRefreshStatus, () => requireBridge().refreshStatus());
  handle(IPC_CHANNELS.bridgeReconnect, () => requireBridge().reconnect());
  handle(IPC_CHANNELS.bridgeClearHistory, () => requireBridge().clearHistory());
  handle(IPC_CHANNELS.bridgeSetStore, (_e, storeId) =>
    requireBridge().setStore(typeof storeId === "string" && storeId.trim() ? storeId.trim() : null),
  );

  handle(IPC_CHANNELS.updaterCheck, () => checkForUpdatesNow());
  handle(IPC_CHANNELS.updaterInstall, () => installUpdateNow());

  // 本机操作留痕：主进程落盘（userData/local-audit.json），渲染层只能追加/清空，不能改文件
  handle(IPC_CHANNELS.auditList, () => requireAudit().list());
  handle(IPC_CHANNELS.auditAppend, (_e, input) => requireAudit().append(sanitizeAuditInput(input)));
  handle(IPC_CHANNELS.auditClear, (_e, operator) =>
    requireAudit().clear(typeof operator === "string" ? operator : ""),
  );
}

// ---------- 会话加固（CSP + refresh cookie 捕获） ----------

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  const csp = buildCsp();
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    // 登录/刷新/登出响应里的 Set-Cookie：捕获并轮换 refresh token（主进程唯一持有者）
    if (details.url.includes(`/api/${API_VERSION}/auth/`)) {
      authSession?.captureFromResponseHeaders(details.responseHeaders);
    }
    const headers = { ...details.responseHeaders };
    if (!isDev && (details.url.startsWith(`${APP_ORIGIN}/`) || details.url.startsWith("file://"))) {
      const hasCsp = Object.keys(headers).some((key) => key.toLowerCase() === "content-security-policy");
      if (!hasCsp) headers["Content-Security-Policy"] = [csp];
    }
    callback({ responseHeaders: headers });
  });
}

// ---------- 生命周期 ----------

app.on("second-instance", () => {
  showMainWindow();
});

app.on("render-process-gone", (_event, webContents, details) => {
  log.error("[main] 渲染进程退出", details);
  if (details.reason === "clean-exit") return;
  const win = BrowserWindow.fromWebContents(webContents);
  if (win && !win.isDestroyed()) win.reload();
});

app.on("child-process-gone", (_event, details) => {
  if (details.reason !== "clean-exit") log.error("[main] 子进程退出", details);
});

app.whenReady().then(async () => {
  // 打包后与「本地跑 dist 冒烟」都经 app://pos 加载渲染层；开发模式走 Vite dev server 时不经过该协议
  registerAppProtocol();

  const store = new BridgeConfigStore({
    defaultServerUrl: __API_BASE_URL__ || undefined,
  });
  let serverUrl = store.load().config.serverUrl;
  authSession = new AuthSession({
    getServerUrl: () => serverUrl,
    warn: (message) => log.warn(message),
  });
  localAudit = new LocalAuditStore();
  hardenSession();

  bridge = new PrintBridge({
    store,
    auth: authSession,
    logger: log,
    onStatusChange: (status: BridgeStatus) => {
      serverUrl = status.config.serverUrl;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.bridgeStatusChanged, status);
      }
      updateTrayMenu();
    },
  });
  registerIpcHandlers();
  await bridge.start();

  mainWindow = createMainWindow();
  createTray();
  setupUpdater(() => mainWindow);
  if (displaySleepBlockerId === null) {
    displaySleepBlockerId = powerSaveBlocker.start("prevent-display-sleep");
  }
  log.info(`[main] 收银台启动 v${app.getVersion()}（dev=${isDev}）`);
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createMainWindow();
  } else {
    showMainWindow();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  bridge?.stop();
  if (displaySleepBlockerId !== null && powerSaveBlocker.isStarted(displaySleepBlockerId)) {
    powerSaveBlocker.stop(displaySleepBlockerId);
    displaySleepBlockerId = null;
  }
});

app.on("window-all-closed", () => {
  // 门店常开电脑：窗口关闭后继续驻留托盘运行打印桥
});

// 供调试/测试读取当前渲染层地址
export function getRendererUrl(): string {
  return rendererUrl;
}
