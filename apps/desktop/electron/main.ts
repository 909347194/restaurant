/**
 * Electron 主进程入口：
 * - 窗口 / 菜单 / 生命周期 / 托盘驻留 / 开机自启（§5.1、§5.3）；
 * - 安全基线：contextIsolation + sandbox + nodeIntegration:false + 白名单 IPC + CSP + 禁新窗口（§5.2）；
 * - 启动门店打印桥（常驻服务，不依赖渲染层登录）；自动更新。
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from "electron";
import log from "electron-log/main";
import {
  PRINT_DEVICE_ROLES,
  PRINT_PAPER_WIDTHS,
  PRINT_TRANSPORTS,
  type PrintDeviceRole,
  type PrintPayload,
  type PrintTransport,
} from "@restaurant/shared";
import {
  IPC_CHANNELS,
  type BridgeConfigInput,
  type BridgeStatus,
} from "@ipc/ipc";
import { PrintBridge } from "./print-bridge";
import { BridgeConfigStore } from "./services/config-store";
import { checkForUpdatesNow, installUpdateNow, setupUpdater } from "./services/updater";

declare const __API_BASE_URL__: string;

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let bridge: PrintBridge | null = null;
let isQuitting = false;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

function resolveAsset(fileName: string): string {
  const packaged = join(process.resourcesPath, fileName);
  if (app.isPackaged && existsSync(packaged)) return packaged;
  const dev = join(__dirname, "../resources", fileName);
  if (existsSync(dev)) return dev;
  return join(process.resourcesPath, fileName);
}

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

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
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
    },
  });

  win.once("ready-to-show", () => {
    if (!process.argv.includes("--hidden")) win.show();
  });

  // 托盘驻留：关闭窗口只隐藏，不退出（门店常开电脑持续打印）
  win.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const current = win.webContents.getURL();
    if (url !== current && !isDev) event.preventDefault();
  });

  if (isDev && process.env["ELECTRON_RENDERER_URL"]) {
    void win.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    void win.loadFile(join(__dirname, "../dist/index.html"));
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

function createTray(): void {
  const iconPath = resolveAsset("tray.png");
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image.isEmpty() ? nativeImage.createFromPath(resolveAsset("icon.png")) : image);
  tray.setToolTip("餐饮收银台 · 打印桥常驻");
  const refreshMenu = () => {
    const status = bridge?.getStatus();
    const label = status
      ? `打印桥：${status.socketState === "CONNECTED" ? "已连接" : "未连接"} / 打印机：${status.deviceStatus}`
      : "打印桥：启动中";
    tray?.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开收银台", click: showMainWindow },
        { label, enabled: false },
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
  };
  refreshMenu();
  tray.on("click", showMainWindow);
  tray.on("double-click", showMainWindow);
  bridge?.onStatus(() => refreshMenu());
}

function sanitizeBridgeInput(raw: unknown): BridgeConfigInput {
  if (!raw || typeof raw !== "object") throw new Error("配置格式不合法");
  const input = raw as Record<string, unknown>;
  const str = (key: string, max = 200): string => {
    const value = input[key];
    if (typeof value !== "string") throw new Error(`配置项 ${key} 须为字符串`);
    return value.trim().slice(0, max);
  };
  const role = str("role", 16) as PrintDeviceRole;
  if (!PRINT_DEVICE_ROLES.includes(role)) throw new Error("打印机角色不合法");
  const transport = str("transport", 16) as PrintTransport;
  if (!PRINT_TRANSPORTS.includes(transport)) throw new Error("传输方式不合法");
  const paperWidth = Number(input.paperWidth);
  if (!PRINT_PAPER_WIDTHS.includes(paperWidth as 58 | 80)) throw new Error("纸宽只支持 58/80");
  const secretRaw = input.secret;
  if (secretRaw !== undefined && typeof secretRaw !== "string") throw new Error("设备凭证格式不合法");
  return {
    serverUrl: str("serverUrl", 300),
    deviceId: str("deviceId", 64),
    deviceName: str("deviceName", 64),
    role,
    transport,
    address: str("address", 128),
    paperWidth: paperWidth as 58 | 80,
    profileId: str("profileId", 64),
    encoding: str("encoding", 32) || "gb18030",
    ...(typeof secretRaw === "string" && secretRaw.trim() ? { secret: secretRaw.trim() } : {}),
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

function registerIpcHandlers(): void {
  const requireBridge = (): PrintBridge => {
    if (!bridge) throw new Error("打印桥尚未启动");
    return bridge;
  };

  ipcMain.handle(IPC_CHANNELS.appVersion, () => app.getVersion());
  ipcMain.handle(IPC_CHANNELS.appGetAutoLaunch, () => getAutoLaunch());
  ipcMain.handle(IPC_CHANNELS.appSetAutoLaunch, (_e: IpcMainInvokeEvent, enabled: unknown) =>
    setAutoLaunch(Boolean(enabled)),
  );

  ipcMain.handle(IPC_CHANNELS.windowMinimize, () => mainWindow?.minimize());
  ipcMain.handle(IPC_CHANNELS.windowToggleMaximize, () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle(IPC_CHANNELS.windowClose, () => mainWindow?.close());

  ipcMain.handle(IPC_CHANNELS.bridgeStatus, () => requireBridge().getStatus());
  ipcMain.handle(IPC_CHANNELS.bridgeGetConfig, () => requireBridge().getConfig());
  ipcMain.handle(IPC_CHANNELS.bridgeSaveConfig, (_e, input: unknown) =>
    requireBridge().saveConfig(sanitizeBridgeInput(input)),
  );
  ipcMain.handle(IPC_CHANNELS.bridgeTestPrint, (_e, payload: PrintPayload | undefined) =>
    requireBridge().testPrint(payload),
  );
  ipcMain.handle(IPC_CHANNELS.bridgeRefreshStatus, () => requireBridge().refreshStatus());
  ipcMain.handle(IPC_CHANNELS.bridgeReconnect, () => requireBridge().reconnect());

  ipcMain.handle(IPC_CHANNELS.updaterCheck, () => checkForUpdatesNow());
  ipcMain.handle(IPC_CHANNELS.updaterInstall, () => installUpdateNow());
}

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  if (!isDev) {
    const csp = buildCsp();
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [csp],
        },
      });
    });
  }
}

app.on("second-instance", () => {
  showMainWindow();
});

app.whenReady().then(async () => {
  hardenSession();
  const store = new BridgeConfigStore();
  bridge = new PrintBridge({
    store,
    logger: log,
    onStatusChange: (status: BridgeStatus) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.bridgeStatusChanged, status);
      }
    },
  });
  registerIpcHandlers();
  await bridge.start();

  mainWindow = createMainWindow();
  createTray();
  setupUpdater(() => mainWindow);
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
});

app.on("window-all-closed", () => {
  // 门店常开电脑：窗口关闭后继续驻留托盘运行打印桥
});
