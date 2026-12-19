/**
 * 打印桥本机配置存储（userData/bridge-config.json）：
 * 设备凭证（设备身份，非员工 JWT）用 Electron safeStorage 加密落盘（Windows DPAPI / macOS Keychain），
 * 门店常开电脑重启后无人登录也能继续打印；渲染层只能写入、不回读明文。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, safeStorage } from "electron";
import { DEFAULT_BRIDGE_CONFIG, type BridgeConfig, type BridgeConfigInput } from "@ipc/ipc";
import type { BridgeStore } from "../print-bridge";

interface PersistedSecret {
  value: string;
  encrypted: boolean;
}

interface PersistedBridgeFile {
  version: 1;
  config: Omit<BridgeConfig, "hasSecret">;
  secret?: PersistedSecret;
  printedKeys?: string[];
}

export class BridgeConfigStore implements BridgeStore {
  private readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath ?? join(app.getPath("userData"), "bridge-config.json");
  }

  private read(): PersistedBridgeFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, config: stripHasSecret(DEFAULT_BRIDGE_CONFIG), printedKeys: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedBridgeFile>;
      return {
        version: 1,
        config: { ...stripHasSecret(DEFAULT_BRIDGE_CONFIG), ...(parsed.config ?? {}) },
        ...(parsed.secret ? { secret: parsed.secret } : {}),
        printedKeys: Array.isArray(parsed.printedKeys) ? parsed.printedKeys : [],
      };
    } catch {
      return { version: 1, config: stripHasSecret(DEFAULT_BRIDGE_CONFIG), printedKeys: [] };
    }
  }

  private write(data: PersistedBridgeFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(data, null, 2), "utf8");
  }

  load(): { config: BridgeConfig; secret: string } {
    const data = this.read();
    const secret = data.secret ? this.decryptSecret(data.secret) : "";
    const config: BridgeConfig = {
      ...stripHasSecret(DEFAULT_BRIDGE_CONFIG),
      ...data.config,
      hasSecret: Boolean(secret),
    };
    return { config, secret };
  }

  save(input: BridgeConfigInput): void {
    const existing = this.read();
    let secret = existing.secret;
    if (input.secret && input.secret.trim().length > 0) {
      secret = this.encryptSecret(input.secret.trim());
    }
    const { secret: _omitSecret, ...config } = input;
    this.write({
      version: 1,
      config: { ...config, serverUrl: config.serverUrl.trim(), deviceId: config.deviceId.trim() },
      ...(secret ? { secret } : {}),
      printedKeys: existing.printedKeys ?? [],
    });
  }

  loadPrintedKeys(): string[] {
    return this.read().printedKeys ?? [];
  }

  savePrintedKeys(keys: string[]): void {
    const data = this.read();
    this.write({ ...data, printedKeys: keys.slice(-1000) });
  }

  private encryptSecret(plain: string): PersistedSecret {
    if (safeStorage.isEncryptionAvailable()) {
      return { value: safeStorage.encryptString(plain).toString("base64"), encrypted: true };
    }
    // 极少数无系统密钥环环境（如部分 Linux 桌面）降级明文，仅记警告不阻断装机
    console.warn("[print-bridge] safeStorage 不可用，设备凭证将以明文保存");
    return { value: plain, encrypted: false };
  }

  private decryptSecret(secret: PersistedSecret): string {
    if (!secret.encrypted) return secret.value;
    try {
      return safeStorage.decryptString(Buffer.from(secret.value, "base64"));
    } catch (err) {
      console.error("[print-bridge] 设备凭证解密失败，请重新绑定设备", err);
      return "";
    }
  }
}

function stripHasSecret(config: BridgeConfig): Omit<BridgeConfig, "hasSecret"> {
  const { hasSecret: _hasSecret, ...rest } = config;
  return rest;
}
