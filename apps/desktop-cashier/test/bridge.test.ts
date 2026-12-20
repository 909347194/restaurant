import { describe, expect, it } from "vitest";
import type { BridgeConfig, BridgeConfigInput, PrintHistoryItem } from "@ipc/ipc";
import { normalizeBridgeConfig, normalizePrinterBinding } from "../electron/print-bridge/config";
import { PrintBridge } from "../electron/print-bridge";
import type { BridgeStore, ProcessedRecords } from "../electron/print-bridge/store";
import type { BridgeAuth, DriverStatus, PrintDriver } from "../electron/print-bridge/types";
import type { PrintDocument } from "../electron/print-bridge/document";

class MemoryStore implements BridgeStore {
  config: BridgeConfig = normalizeBridgeConfig(undefined, { clientId: "client-1" });
  history: PrintHistoryItem[] = [];
  processed: ProcessedRecords = {};

  load() {
    return { config: this.config };
  }
  save(config: BridgeConfigInput) {
    this.config = normalizeBridgeConfig(config, { clientId: this.config.clientId });
  }
  loadHistory() {
    return this.history;
  }
  saveHistory(items: PrintHistoryItem[]) {
    this.history = items;
  }
  loadProcessed() {
    return this.processed;
  }
  saveProcessed(records: ProcessedRecords) {
    this.processed = records;
  }
}

class FakeAuth implements BridgeAuth {
  authenticated = false;
  private readonly listeners = new Set<() => void>();

  isAuthenticated() {
    return this.authenticated;
  }
  async getAccessToken() {
    return this.authenticated ? "token" : null;
  }
  async getIdentity() {
    return this.authenticated ? { storeId: "store-1", name: "收银员" } : null;
  }
  invalidateAccessToken() {
    // noop
  }
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

class FakeDriver implements PrintDriver {
  readonly name = "fake";
  printed: PrintDocument[] = [];
  statusResult: DriverStatus = {
    online: true,
    paperOut: false,
    coverOpen: false,
    error: null,
    supportedStatus: true,
    checkedAt: 1_700_000_000_000,
  };

  async print(document: PrintDocument) {
    this.printed.push(document);
  }
  async status() {
    return this.statusResult;
  }
}

function createBridge() {
  const store = new MemoryStore();
  const auth = new FakeAuth();
  const driver = new FakeDriver();
  const bridge = new PrintBridge({
    store,
    auth,
    driverFactory: () => driver,
    statusIntervalMs: 60_000,
    reRegisterDelayMs: 10,
  });
  return { store, auth, driver, bridge };
}

describe("打印桥配置归一化", () => {
  it("补齐 clientId、去重设备编码、过滤非法枚举", () => {
    const binding = normalizePrinterBinding({
      code: " FRONT-01 ",
      name: "",
      transport: "BAD" as never,
      address: " 192.168.1.50 ",
      paperWidth: 99 as never,
      profileId: "",
      encoding: "",
    });
    expect(binding).toEqual({
      code: "FRONT-01",
      name: "FRONT-01",
      transport: "NETWORK",
      address: "192.168.1.50",
      paperWidth: 80,
      profileId: "",
      encoding: "gb18030",
    });
    expect(normalizePrinterBinding({ code: "  " })).toBeNull();

    const config = normalizeBridgeConfig(
      {
        serverUrl: "https://pos.example.com/",
        clientId: "",
        printers: [
          { code: "A", name: "A", transport: "NETWORK", address: "10.0.0.1", paperWidth: 80, profileId: "", encoding: "gb18030" },
          { code: "A", name: "重复", transport: "USB", address: "", paperWidth: 58, profileId: "", encoding: "gb18030" },
          { code: "", name: "无编码", transport: "USB", address: "", paperWidth: 58, profileId: "", encoding: "gb18030" },
        ],
      },
      { serverUrl: "http://localhost:3000", clientId: "client-1" },
    );
    expect(config.serverUrl).toBe("https://pos.example.com");
    expect(config.clientId).toBe("client-1");
    expect(config.printers).toHaveLength(1);
    expect(config.printers[0]?.name).toBe("A");
  });
});

describe("PrintBridge 状态与测试打印", () => {
  it("未绑定打印机：configured=false，不建连", async () => {
    const { bridge } = createBridge();
    await bridge.start();
    const status = bridge.getStatus();
    expect(status.configured).toBe(false);
    expect(status.socketState).toBe("DISCONNECTED");
    expect(status.authenticated).toBe(false);
    bridge.stop();
  });

  it("绑定打印机但未登录：进入等待登录，不发起连接", async () => {
    const { bridge } = createBridge();
    await bridge.start();
    const status = await bridge.saveConfig({
      serverUrl: "http://localhost:3000",
      clientId: "client-1",
      printers: [
        { code: "FRONT-01", name: "前台小票机", transport: "NETWORK", address: "192.168.1.50", paperWidth: 80, profileId: "", encoding: "gb18030" },
      ],
    });
    expect(status.configured).toBe(true);
    expect(status.authenticated).toBe(false);
    expect(status.socketState).toBe("UNAUTHORIZED");
    expect(status.lastError).toContain("登录");
    expect(status.printers).toHaveLength(1);
    expect(status.printers[0]?.online).toBe(false);
    bridge.stop();
  });

  it("测试打印走本机驱动并可探测状态；清空历史生效", async () => {
    const { bridge, driver, store } = createBridge();
    await bridge.start();
    await bridge.saveConfig({
      serverUrl: "http://localhost:3000",
      clientId: "client-1",
      printers: [
        { code: "FRONT-01", name: "前台小票机", transport: "NETWORK", address: "192.168.1.50", paperWidth: 58, profileId: "", encoding: "gb18030" },
      ],
    });
    const result = await bridge.testPrint("FRONT-01");
    expect(result.ok).toBe(true);
    expect(driver.printed).toHaveLength(1);
    expect(driver.printed[0]?.paperWidth).toBe(58);

    const status = await bridge.refreshStatus();
    expect(status.printers[0]?.online).toBe(true);
    expect(status.printers[0]?.checkedAt).toBe(1_700_000_000_000);

    store.history = [
      {
        taskNo: "PT-1",
        kind: "FRONT",
        templateId: "receipt-default",
        printerCode: "FRONT-01",
        result: "PRINTED",
        reason: null,
        at: Date.now(),
      },
    ];
    expect(bridge.clearHistory().history).toHaveLength(0);
    expect(store.history).toHaveLength(0);
    bridge.stop();
  });

  it("测试打印未绑定编码时明确报错", async () => {
    const { bridge } = createBridge();
    await bridge.start();
    const result = await bridge.testPrint("NOPE");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("绑定");
    bridge.stop();
  });

  it("未登录时已配置也不对外泄露云端状态", async () => {
    const { bridge } = createBridge();
    await bridge.start();
    const status = await bridge.saveConfig({
      serverUrl: "http://localhost:3000",
      clientId: "client-1",
      printers: [],
    });
    expect(status.configured).toBe(false);
    expect(status.storeId).toBeNull();
    bridge.stop();
  });
});
