/* eslint-disable @typescript-eslint/no-explicit-any -- 测试替身需模拟 axios 拦截器/socket 的动态载荷，真实类型由被测模块保证 */
/**
 * 桌面端 KDS 壳适配器单测：
 * - bootstrap：主进程设备身份写入内存会话，未登录/总部账号不污染会话；
 * - HTTP：Bearer 注入、成功码拆包、失败码拒绝；
 * - 401 续期：重新 bootstrap 后带新 token 重试一次，续期失败/非 401 不重试，且绝不无限重试；
 * - Realtime：入本店 Room、事件转发、状态透传、断开清理。
 *
 * client 是模块级 axios 单例，这里用假 client 捕获拦截器并模拟请求链，
 * 不依赖真实网络或 Electron 主进程。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUCCESS_CODE, SOCKET_CLIENT_EVENTS, SOCKET_EVENTS } from "@restaurant/shared";

/** 跨 vi.mock 边界共享的可控状态（vi.hoisted 保证提升后仍可引用） */
const shared = vi.hoisted(() => ({
  requestInterceptors: [] as Array<(config: any) => any>,
  responseInterceptors: [] as Array<{
    fulfilled?: (res: any) => any;
    rejected?: (err: any) => any;
  }>,
  sent: [] as Array<{ url: string; auth?: string }>,
  plan: null as null | ((config: any) => any),
  bootstrap: vi.fn(),
  io: vi.fn(),
}));

vi.mock("axios", () => {
  const client: any = {
    interceptors: {
      request: {
        use: (fn: any) => {
          shared.requestInterceptors.push(fn);
          return 0;
        },
      },
      response: {
        use: (fulfilled: any, rejected: any) => {
          shared.responseInterceptors.push({ fulfilled, rejected });
          return 0;
        },
      },
    },
    async request(config: any) {
      // 模拟 axios 的 mergeConfig：每次请求把 headers 规整为带 set() 的对象
      const raw = config.headers ?? {};
      const headers: any =
        typeof raw.set === "function"
          ? raw
          : {
              ...raw,
              set(key: string, value: string) {
                (this as any)[key] = value;
              },
              get(key: string) {
                return (this as any)[key];
              },
            };
      let cfg = { ...config, headers };
      for (const fn of shared.requestInterceptors) cfg = (await fn(cfg)) ?? cfg;
      shared.sent.push({ url: cfg.url, auth: cfg.headers.Authorization });
      try {
        let res = await shared.plan!(cfg);
        for (const ic of shared.responseInterceptors) {
          if (ic.fulfilled) res = (await ic.fulfilled(res)) ?? res;
        }
        return res;
      } catch (err) {
        let current: any = err;
        for (const ic of shared.responseInterceptors) {
          if (ic.rejected) {
            try {
              // 响应拦截器的 rejected handler 返回的新 promise 若成功，整条链 resolve
              return await ic.rejected(current);
            } catch (next) {
              current = next;
            }
          }
        }
        throw current;
      }
    },
    get(url: string, config: any) {
      return client.request({ ...config, url, method: "get" });
    },
  };
  return { default: { create: () => client } };
});

vi.mock("@/shared/bridge", () => ({
  desktop: { auth: { bootstrap: shared.bootstrap } },
}));

vi.mock("socket.io-client", () => ({ io: shared.io }));

import {
  bootstrapKdsDevice,
  createDesktopKdsRealtimeAdapter,
  kdsDevice,
  kdsHttpAdapter,
} from "../src/modules/kds/api/kds.adapter";

const okResponse = (config: any, data: unknown) => ({
  config,
  status: 200,
  data: { code: SUCCESS_CODE, data, message: "ok" },
});
const httpError = (status: number, config: any) => ({ response: { status }, config });

function setBootstrap(token: string | null, storeId: string | null) {
  shared.bootstrap.mockResolvedValue({
    token,
    identity: storeId ? { storeId, name: "测试店" } : null,
  });
}

beforeEach(() => {
  shared.sent.length = 0;
  shared.bootstrap.mockReset();
  shared.io.mockReset();
  kdsDevice.token = "";
  kdsDevice.storeId = "";
  shared.plan = (config) => okResponse(config, []);
});

describe("bootstrapKdsDevice", () => {
  it("主进程返回门店身份时写入设备会话并返回 true", async () => {
    setBootstrap("tok-1", "s1");
    await expect(bootstrapKdsDevice()).resolves.toBe(true);
    expect(kdsDevice).toMatchObject({ token: "tok-1", storeId: "s1" });
  });

  it("未登录/总部账号（无门店身份）返回 false，不污染已有会话", async () => {
    kdsDevice.token = "old";
    kdsDevice.storeId = "s0";
    setBootstrap(null, null);
    await expect(bootstrapKdsDevice()).resolves.toBe(false);
    expect(kdsDevice).toMatchObject({ token: "old", storeId: "s0" });
  });

  it("有 token 但缺 storeId 仍视为失败", async () => {
    setBootstrap("tok", null);
    await expect(bootstrapKdsDevice()).resolves.toBe(false);
  });
});

describe("kdsHttpAdapter.get：鉴权与拆包", () => {
  it("注入 Bearer token 并按成功码拆包出 data", async () => {
    setBootstrap("tok-1", "s1");
    await bootstrapKdsDevice();
    shared.plan = (config) => okResponse(config, [{ id: "o1" }]);

    const data = await kdsHttpAdapter.get("/kds/tickets", { storeId: "s1" });
    expect(data).toEqual([{ id: "o1" }]);
    expect(shared.sent[0]?.auth).toBe("Bearer tok-1");
  });

  it("业务失败码（非 SUCCESS_CODE）拒绝请求", async () => {
    setBootstrap("tok-1", "s1");
    await bootstrapKdsDevice();
    shared.plan = (config) => ({
      config,
      data: { code: 500, message: "后端异常", data: null },
    });

    await expect(kdsHttpAdapter.get("/kds/tickets")).rejects.toThrow("后端异常");
  });
});

describe("401 自动续期与重试", () => {
  it("401 → 重新 bootstrap → 带新 token 重试一次成功", async () => {
    setBootstrap("tok-old", "s1");
    await bootstrapKdsDevice();
    shared.bootstrap.mockReset();
    setBootstrap("tok-new", "s1");

    let attempt = 0;
    shared.plan = (config) => {
      attempt += 1;
      if (attempt === 1) throw httpError(401, config);
      return okResponse(config, [{ id: "o1" }]);
    };

    const data = await kdsHttpAdapter.get("/kds/tickets");
    expect(data).toEqual([{ id: "o1" }]);
    expect(shared.bootstrap).toHaveBeenCalledTimes(1);
    expect(shared.sent).toHaveLength(2);
    expect(shared.sent[0]?.auth).toBe("Bearer tok-old");
    expect(shared.sent[1]?.auth).toBe("Bearer tok-new");
    expect(kdsDevice.token).toBe("tok-new");
  });

  it("续期失败（未登录）时抛出原错误，且不发起重试请求", async () => {
    setBootstrap("tok-old", "s1");
    await bootstrapKdsDevice();
    shared.bootstrap.mockReset();
    shared.bootstrap.mockResolvedValue({ token: null, identity: null });
    shared.plan = (config) => {
      throw httpError(401, config);
    };

    await expect(kdsHttpAdapter.get("/kds/tickets")).rejects.toBeTruthy();
    expect(shared.sent).toHaveLength(1);
  });

  it("重试后仍 401 不再二次续期（防无限循环）", async () => {
    setBootstrap("tok-old", "s1");
    await bootstrapKdsDevice();
    shared.bootstrap.mockReset();
    setBootstrap("tok-new", "s1");
    shared.plan = (config) => {
      throw httpError(401, config);
    };

    await expect(kdsHttpAdapter.get("/kds/tickets")).rejects.toBeTruthy();
    expect(shared.bootstrap).toHaveBeenCalledTimes(1);
    expect(shared.sent).toHaveLength(2);
  });

  it("非 401 错误不触发续期", async () => {
    setBootstrap("tok", "s1");
    await bootstrapKdsDevice();
    shared.bootstrap.mockReset();
    shared.plan = (config) => {
      throw httpError(500, config);
    };

    await expect(kdsHttpAdapter.get("/kds/tickets")).rejects.toBeTruthy();
    expect(shared.bootstrap).not.toHaveBeenCalled();
    expect(shared.sent).toHaveLength(1);
  });
});

/** 假 socket：记录监听/解绑/emit，并可手动触发事件回调 */
function fakeSocket() {
  const handlers: Record<string, (...args: any[]) => void> = {};
  const ioHandlers: Record<string, (...args: any[]) => void> = {};
  const emits: Array<[string, any]> = [];
  const offs: string[] = [];
  let disconnected = false;
  const socket = {
    on: (event: string, fn: (...args: any[]) => void) => {
      handlers[event] = fn;
    },
    off: (event: string) => {
      offs.push(event);
      delete handlers[event];
    },
    emit: (event: string, payload: any) => {
      emits.push([event, payload]);
    },
    disconnect: () => {
      disconnected = true;
    },
    io: {
      on: (event: string, fn: (...args: any[]) => void) => {
        ioHandlers[event] = fn;
      },
      off: (event: string) => {
        delete ioHandlers[event];
      },
    },
  };
  return { socket, handlers, ioHandlers, emits, offs, isDisconnected: () => disconnected };
}

describe("createDesktopKdsRealtimeAdapter", () => {
  beforeEach(() => {
    kdsDevice.token = "tok";
    kdsDevice.storeId = "s1";
  });

  it("connect 后入本店 Room 并上报 connected", () => {
    const fake = fakeSocket();
    shared.io.mockReturnValue(fake.socket);
    const statuses: string[] = [];

    const adapter = createDesktopKdsRealtimeAdapter();
    adapter.connect({ onEvent: () => {}, onStatus: (s) => statuses.push(s) });
    fake.handlers["connect"]?.();

    expect(statuses).toContain("connected");
    expect(fake.emits).toContainEqual([SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: "s1" }]);
  });

  it("转发新单与状态变更事件，交由共享层判断门店", () => {
    const fake = fakeSocket();
    shared.io.mockReturnValue(fake.socket);
    const events: Array<[string, any]> = [];

    const adapter = createDesktopKdsRealtimeAdapter();
    adapter.connect({ onEvent: (event, payload) => events.push([event, payload]) });
    const payload = { storeId: "s1", orderId: "o1", orderNo: "n1", status: "PAID" };
    fake.handlers[SOCKET_EVENTS.KDS_TICKET_NEW]?.(payload);
    fake.handlers[SOCKET_EVENTS.KDS_TICKET_CHANGED]?.({ ...payload, status: "PREPARING" });

    expect(events.map(([event]) => event)).toEqual([
      SOCKET_EVENTS.KDS_TICKET_NEW,
      SOCKET_EVENTS.KDS_TICKET_CHANGED,
    ]);
  });

  it("subscribeStore 可切换到指定门店 Room", () => {
    const fake = fakeSocket();
    shared.io.mockReturnValue(fake.socket);

    const adapter = createDesktopKdsRealtimeAdapter();
    adapter.connect({ onEvent: () => {} });
    adapter.subscribeStore?.("s2");

    expect(fake.emits).toContainEqual([SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: "s2" }]);
  });

  it("断线/重连状态透传给宿主", () => {
    const fake = fakeSocket();
    shared.io.mockReturnValue(fake.socket);
    const statuses: string[] = [];

    const adapter = createDesktopKdsRealtimeAdapter();
    adapter.connect({ onEvent: () => {}, onStatus: (s) => statuses.push(s) });
    fake.handlers["disconnect"]?.();
    fake.ioHandlers["reconnect_attempt"]?.();

    expect(statuses).toEqual(["disconnected", "reconnecting"]);
  });

  it("disconnect 解绑 KDS 事件监听并断开 socket", () => {
    const fake = fakeSocket();
    shared.io.mockReturnValue(fake.socket);

    const adapter = createDesktopKdsRealtimeAdapter();
    const conn = adapter.connect({ onEvent: () => {} });
    conn.disconnect();

    expect(fake.offs).toContain(SOCKET_EVENTS.KDS_TICKET_NEW);
    expect(fake.offs).toContain(SOCKET_EVENTS.KDS_TICKET_CHANGED);
    expect(fake.isDisconnected()).toBe(true);
  });
});
