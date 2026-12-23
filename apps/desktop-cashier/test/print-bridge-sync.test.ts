/* eslint-disable @typescript-eslint/no-explicit-any -- 测试替身模拟 socket.io-client 事件回调 */
/**
 * 打印桥与收银门店同步 + 待打提示重拉单测：
 * - 超管/未绑定门店账号（/auth/me storeId=null）：渲染层同步活动门店后可激活打印桥并按该店注册；
 * - 多店账号在收银台切店：打印桥重连并以新门店重新注册；
 * - 云端 print:task:hint（跨实例/多机待打提示）：打印桥重新 register 拉取 PENDING。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeConfig, BridgeConfigInput, PrintHistoryItem } from "@ipc/ipc";
import { normalizeBridgeConfig } from "../electron/print-bridge/config";
import { PrintBridge } from "../electron/print-bridge";
import type { BridgeStore, ProcessedRecords } from "../electron/print-bridge/store";
import type { BridgeAuth } from "../electron/print-bridge/types";

const shared = vi.hoisted(() => ({
  io: vi.fn(),
  sockets: [] as any[],
  registers: [] as Array<{ clientId: string; storeId: string; printerCodes?: string[] }>,
}));

vi.mock("socket.io-client", () => ({ io: shared.io }));

function makeFakeSocket() {
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const socket: any = {
    connected: false,
    on(event: string, handler: (...args: any[]) => void) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return socket;
    },
    once(event: string, handler: (...args: any[]) => void) {
      const wrapper = (...args: any[]) => {
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter((h) => h !== wrapper),
        );
        handler(...args);
      };
      return socket.on(event, wrapper);
    },
    emit(event: string, payload: any, cb?: (res: any) => void) {
      if (event === "print:client:register") {
        shared.registers.push(payload);
        cb?.({ ok: true, dispatched: 0 });
      } else if (event === "print:task:ack") {
        cb?.({ ok: true });
      }
      return socket;
    },
    timeout() {
      return {
        emit: (event: string, payload: any, cb?: (res: any) => void) =>
          socket.emit(event, payload, cb),
      };
    },
    disconnect() {
      socket.connected = false;
    },
    removeAllListeners() {
      handlers.clear();
    },
    trigger(event: string, ...args: any[]) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(...args);
    },
  };
  return socket;
}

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
  authenticated = true;
  constructor(private readonly storeId: string | null) {}
  isAuthenticated() {
    return this.authenticated;
  }
  async getAccessToken() {
    return this.authenticated ? "token" : null;
  }
  async getIdentity() {
    return this.authenticated ? { storeId: this.storeId, name: "收银员" } : null;
  }
  invalidateAccessToken() {
    // noop
  }
  onChange() {
    return () => undefined;
  }
}

const flush = () => new Promise((r) => setTimeout(r, 10));

async function readyBridge(identityStoreId: string | null) {
  const bridge = new PrintBridge({
    store: new MemoryStore(),
    auth: new FakeAuth(identityStoreId),
    statusIntervalMs: 60_000,
  });
  await bridge.start();
  await bridge.saveConfig({
    serverUrl: "http://localhost:3000",
    clientId: "client-1",
    printers: [
      {
        code: "FRONT-01",
        name: "前台小票机",
        transport: "NETWORK",
        address: "192.168.1.50",
        paperWidth: 80,
        profileId: "",
        encoding: "gb18030",
      },
    ],
  });
  return bridge;
}

beforeEach(() => {
  shared.sockets = [];
  shared.registers = [];
  shared.io.mockReset();
  shared.io.mockImplementation(() => {
    const socket = makeFakeSocket();
    shared.sockets.push(socket);
    return socket;
  });
});

describe("打印桥：活动门店同步与待打提示", () => {
  it("账号未绑定门店（超管）：未同步门店前提示选店；setStore 后按所选门店注册", async () => {
    const bridge = await readyBridge(null);
    try {
      expect(bridge.getStatus().socketState).toBe("UNAUTHORIZED");
      expect(bridge.getStatus().lastError).toContain("选择门店");

      const status = await bridge.setStore("store-B");
      const socket = shared.sockets[shared.sockets.length - 1]!;
      socket.connected = true;
      socket.trigger("socket:ready");
      await flush();
      expect(shared.registers).toHaveLength(1);
      expect(shared.registers[0]).toMatchObject({ storeId: "store-B", printerCodes: ["FRONT-01"] });
      expect(status.socketState).toBe("CONNECTING");
      expect(bridge.getStatus().storeId).toBe("store-B");
    } finally {
      bridge.stop();
    }
  });

  it("单店账号默认按账号绑定门店注册（不依赖 setStore）", async () => {
    const bridge = await readyBridge("store-1");
    try {
      const socket = shared.sockets[shared.sockets.length - 1]!;
      socket.connected = true;
      socket.trigger("socket:ready");
      await flush();
      expect(shared.registers[0]?.storeId).toBe("store-1");
    } finally {
      bridge.stop();
    }
  });

  it("多店账号切换门店：重连并按新门店重新注册", async () => {
    const bridge = await readyBridge("store-1");
    try {
      const first = shared.sockets[shared.sockets.length - 1]!;
      first.connected = true;
      first.trigger("socket:ready");
      await flush();
      expect(shared.registers[0]?.storeId).toBe("store-1");

      await bridge.setStore("store-2");
      const second = shared.sockets[shared.sockets.length - 1]!;
      expect(second).not.toBe(first);
      second.connected = true;
      second.trigger("socket:ready");
      await flush();
      const last = shared.registers[shared.registers.length - 1];
      expect(last?.storeId).toBe("store-2");
      expect(bridge.getStatus().storeId).toBe("store-2");
    } finally {
      bridge.stop();
    }
  });

  it("收到 print:task:hint 后重新 register 拉取 PENDING", async () => {
    const bridge = await readyBridge("store-1");
    try {
      const socket = shared.sockets[shared.sockets.length - 1]!;
      socket.connected = true;
      socket.trigger("socket:ready");
      await flush();
      const before = shared.registers.length;
      expect(before).toBe(1);

      socket.trigger("print:task:hint", { storeId: "store-1" });
      await flush();
      expect(shared.registers.length).toBe(before + 1);
      expect(shared.registers[shared.registers.length - 1]?.storeId).toBe("store-1");
    } finally {
      bridge.stop();
    }
  });
});
