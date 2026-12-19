/**
 * 自动更新（§5.4）：electron-updater + generic provider（自建 OSS/COS + CDN）。
 * 启动后延迟检查 + 营业低峰（14:00 / 04:00）检查；后台下载，下载完成后由用户确认重启安装，
 * 不在营业高峰强制重启。开发环境不检查更新。
 */
import { app, type BrowserWindow } from "electron";
import { autoUpdater } from "electron-updater";
import log from "electron-log/main";
import { IPC_CHANNELS, type UpdateInfo } from "@ipc/ipc";

let getWindowRef: () => BrowserWindow | null = () => null;

export function setupUpdater(getWindow: () => BrowserWindow | null): void {
  getWindowRef = getWindow;
  log.transports.file.level = "info";
  autoUpdater.logger = log;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  const feedUrl = process.env.UPDATE_FEED_URL;
  if (feedUrl) {
    autoUpdater.setFeedURL({ provider: "generic", url: feedUrl });
  }

  autoUpdater.on("update-downloaded", (info) => {
    log.info(`[updater] 新版本已下载：${info.version}`);
    getWindowRef()?.webContents.send(IPC_CHANNELS.updaterDownloaded, {
      version: info.version,
    } satisfies UpdateInfo);
  });
  autoUpdater.on("error", (err) => {
    log.warn("[updater] 检查/下载更新失败", err);
  });

  if (!app.isPackaged) return;

  // 启动 30 秒后首次检查（避开开机高峰）
  setTimeout(() => {
    void safeCheck();
  }, 30_000);

  // 营业低峰定时检查：每小时看一次，只在 14:00 / 04:00 触发
  setInterval(
    () => {
      const hour = new Date().getHours();
      if (hour === 14 || hour === 4) void safeCheck();
    },
    60 * 60 * 1000,
  );
}

async function safeCheck(): Promise<void> {
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    log.warn("[updater] 检查更新失败", err);
  }
}

export async function checkForUpdatesNow(): Promise<{ available: boolean; version?: string }> {
  if (!app.isPackaged) return { available: false };
  try {
    const result = await autoUpdater.checkForUpdates();
    const version = result?.updateInfo.version;
    if (version && version !== app.getVersion()) {
      return { available: true, version };
    }
    return { available: false };
  } catch (err) {
    log.warn("[updater] 手动检查更新失败", err);
    return { available: false };
  }
}

export function installUpdateNow(): void {
  if (!app.isPackaged) return;
  autoUpdater.quitAndInstall(false, true);
}
