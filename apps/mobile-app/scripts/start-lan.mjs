#!/usr/bin/env node
/**
 * 启动移动端 Expo（LAN）：
 * - 自动读取当前 WLAN / Wi-Fi 的 IPv4，避免 WLAN IP 变化后二维码和 API 地址失效；
 * - 写入 apps/mobile-app/.env.local（已被 git 忽略），供之后直接执行 npx expo start 复用；
 * - 使用当前 IP 设置 EXPO_PUBLIC_* 与 Metro 主机名，再启动 expo start --lan。
 *
 * 用法：
 *   corepack pnpm --filter @restaurant/mobile-app start:lan
 *   node apps/mobile-app/scripts/start-lan.mjs --clear
 *   EXPO_LAN_IP=192.168.1.20 node apps/mobile-app/scripts/start-lan.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXPO_PORT = 8081;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function getPortListenerPid(port) {
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)`,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      return /^\d+$/.test(out) ? Number(out) : null;
    }
    const out = execFileSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\s+/)[0];
    return /^\d+$/.test(out) ? Number(out) : null;
  } catch {
    return null;
  }
}

function getProcessCommandLine(pid) {
  try {
    if (process.platform === "win32") {
      return execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
    }
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/** 自动停掉上一次由本脚本/npx expo start 拉起的 8081 进程，避免端口冲突 */
function stopExistingExpo() {
  const pid = getPortListenerPid(EXPO_PORT);
  if (!pid) return;
  const cmd = getProcessCommandLine(pid);
  if (!/expo|mobile-app|start-lan/i.test(cmd)) {
    console.error(`[Expo LAN] 端口 ${EXPO_PORT} 被其他进程占用（PID ${pid}），请先手动释放端口。`);
    process.exit(1);
  }
  console.log(`[Expo LAN] 检测到旧 Expo 占用 ${EXPO_PORT}（PID ${pid}），正在停止旧进程...`);
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      // 进程可能已退出
    }
  } else {
    try {
      process.kill(pid, "SIGTERM");
      sleep(800);
      process.kill(pid, "SIGKILL");
    } catch {
      // 进程可能已退出
    }
  }
  for (let i = 0; i < 20; i += 1) {
    if (!getPortListenerPid(EXPO_PORT)) return;
    sleep(250);
  }
  console.error(`[Expo LAN] 旧进程未能释放 ${EXPO_PORT} 端口，请手动关闭后重试。`);
  process.exit(1);
}

function isVirtualInterface(name) {
  return /(vEthernet|WSL|VMware|VirtualBox|vbox|Hyper-V|Loopback|Docker|TAP|Tailscale|ZeroTier)/i.test(
    name,
  );
}

function pickLanIp() {
  const override = process.env.EXPO_LAN_IP?.trim();
  if (override) return { name: "EXPO_LAN_IP", address: override };

  const candidates = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (!addresses || isVirtualInterface(name)) continue;
    for (const addr of addresses) {
      if ((addr.family !== "IPv4" && addr.family !== 4) || addr.internal) continue;
      if (addr.address.startsWith("169.254.")) continue;
      let score = 0;
      if (/^(WLAN|Wi-?Fi|Wireless|无线网络连接|无线局域网适配器)/i.test(name)) score += 100;
      if (/^(Ethernet|以太网)/i.test(name)) score += 10;
      if (addr.address.startsWith("192.168.")) score += 5;
      else if (addr.address.startsWith("10.")) score += 3;
      else if (addr.address.startsWith("172.")) score += 2;
      candidates.push({ name, address: addr.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] ?? null;
}

const lan = pickLanIp();
if (!lan) {
  console.error("[Expo LAN] 未找到可用的局域网 IPv4 地址；请确认本机已连接 Wi-Fi/以太网，或手动指定 EXPO_LAN_IP。");
  process.exit(1);
}

const env = {
  ...process.env,
  EXPO_LAN_IP: lan.address,
  REACT_NATIVE_PACKAGER_HOSTNAME: lan.address,
  EXPO_PUBLIC_API_URL: `http://${lan.address}:3000/api/v1`,
  EXPO_PUBLIC_SOCKET_URL: `http://${lan.address}:3000`,
  EXPO_PUBLIC_CONSUMER_APP_URL: `http://${lan.address}:5175`,
  EXPO_PUBLIC_MANAGEMENT_APP_URL: `http://${lan.address}:5173`,
};

const envLocal = [
  `EXPO_PUBLIC_API_URL=${env.EXPO_PUBLIC_API_URL}`,
  `EXPO_PUBLIC_SOCKET_URL=${env.EXPO_PUBLIC_SOCKET_URL}`,
  `EXPO_PUBLIC_CONSUMER_APP_URL=${env.EXPO_PUBLIC_CONSUMER_APP_URL}`,
  `EXPO_PUBLIC_MANAGEMENT_APP_URL=${env.EXPO_PUBLIC_MANAGEMENT_APP_URL}`,
  `REACT_NATIVE_PACKAGER_HOSTNAME=${lan.address}`,
  "",
].join("\n");
writeFileSync(path.join(appDir, ".env.local"), envLocal, "utf8");

console.log(`[Expo LAN] 网卡: ${lan.name}  当前 IP: ${lan.address}`);
console.log(`[Expo LAN] 扫码地址: exp://${lan.address}:8081`);
console.log(`[Expo LAN] API: ${env.EXPO_PUBLIC_API_URL}`);
console.log(`[Expo LAN] 已写入 apps/mobile-app/.env.local`);

const qrUrl = `exp://${lan.address}:8081`;
const expoDir = path.join(appDir, ".expo");
const qrPath = path.join(expoDir, "lan-qr.png");
try {
  mkdirSync(expoDir, { recursive: true });
  await QRCode.toFile(qrPath, qrUrl, { width: 462, margin: 4, errorCorrectionLevel: "M" });
  console.log(`[Expo LAN] 二维码已同步更新: ${qrPath}`);
} catch (err) {
  console.warn(`[Expo LAN] 二维码图片生成失败（终端二维码仍可用）: ${err.message}`);
}

stopExistingExpo();

const extraArgs = process.argv.slice(2);
const args = ["expo", "start", "--lan", ...extraArgs];
const command = process.platform === "win32" ? "npx.cmd" : "npx";
const child = spawn(command, args, {
  cwd: appDir,
  env,
  stdio: "inherit",
  shell: process.platform === "win32",
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
child.on("error", (err) => {
  console.error(`[Expo LAN] 启动 Expo 失败: ${err.message}`);
  process.exit(1);
});