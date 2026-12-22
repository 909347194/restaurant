/* eslint-disable @typescript-eslint/no-explicit-any -- 测试替身需模拟 axios 拦截器/socket 的动态载荷，真实类型由被测模块保证 */
/**
 * 店长工作台独立窗口适配器单测：
 * - bootstrap：店长 + 本店 + 权限码齐全才写内存会话，任一不满足不污染；
 * - HTTP：Bearer 注入、成功码拆包、失败码拒绝；
 * - 401：重新 bootstrap 后带新 token 重试一次，续期失败不重试，防无限循环。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUCCESS_CODE } from "@restaurant/shared";

const shared = vi.hoisted(() => ({
  requestInterceptors: [] as Array<(config: any) => any>,
  responseInterceptors: [] as Array<{
    fulfilled?: (res: any) => any;
    rejected?: (err: any) => any;
  }>,
  sent: [] as Array<{ url: string; auth?: string }>,
  plan: null as null | ((config: any) => any),
  bootstrap: vi.fn(),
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
    post(url: string, body: any, config: any) {
      return client.request({ ...config, url, data: body, method: "post" });
    },
    patch(url: string, body: any, config: any) {
      return client.request({ ...config, url, data: body, method: "patch" });
    },
    put(url: string, body: any, config: any) {
      return client.request({ ...config, url, data: body, method: "put" });
    },
    delete(url: string, config: any) {
      return client.request({ ...config, url, method: "delete" });
    },
  };
  return { default: { create: () => client } };
});

vi.mock("@/shared/bridge", () => ({
  desktop: { auth: { bootstrap: shared.bootstrap } },
}));

// dish/store api 工厂只是把 client 包一层路径，测试不关心其默认单例；避免连带加载 http.ts 的真实拦截器
vi.mock("@/api/http", () => ({
  http: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

import {
  bootstrapManagerDevice,
  managerDevice,
  managerHttp,
} from "../src/modules/store/api/manager.adapter";

const okIdentity = {
  storeId: "s1",
  name: "张店长",
  employeeNo: "E001",
  roles: ["STORE_MANAGER"],
  permissions: ["menu:store:write"],
};

const okResponse = (config: any, data: unknown) => ({
  config,
  status: 200,
  data: { code: SUCCESS_CODE, data, message: "ok" },
});
const httpError = (status: number, config: any) => ({ response: { status }, config });

function setBootstrap(token: string | null, identity: typeof okIdentity | null) {
  shared.bootstrap.mockResolvedValue({ token, identity });
}

beforeEach(() => {
  shared.sent.length = 0;
  shared.bootstrap.mockReset();
  managerDevice.token = "";
  managerDevice.storeId = "";
  managerDevice.name = "";
  managerDevice.employeeNo = "";
  managerDevice.roles = [];
  managerDevice.permissions = [];
  shared.plan = (config) => okResponse(config, null);
});

describe("bootstrapManagerDevice：设备凭证与三重门禁", () => {
  it("店长 + 本店 + 权限码齐全时写入完整身份", async () => {
    setBootstrap("tok-1", okIdentity);
    await expect(bootstrapManagerDevice()).resolves.toEqual({ ok: true });
    expect(managerDevice).toMatchObject({
      token: "tok-1",
      storeId: "s1",
      name: "张店长",
      employeeNo: "E001",
      roles: ["STORE_MANAGER"],
      permissions: ["menu:store:write"],
    });
  });

  it("非店长角色拒绝，且不污染已有会话", async () => {
    managerDevice.token = "old";
    managerDevice.storeId = "s0";
    setBootstrap("tok", { ...okIdentity, roles: ["STAFF"] });
    const result = await bootstrapManagerDevice();
    expect(result.ok).toBe(false);
    expect(managerDevice).toMatchObject({ token: "old", storeId: "s0" });
  });

  it("无门店菜品维护权限拒绝", async () => {
    setBootstrap("tok", { ...okIdentity, permissions: [] });
    const result = await bootstrapManagerDevice();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("权限");
  });

  it("总部账号（无门店）拒绝", async () => {
    setBootstrap("tok", { ...okIdentity, storeId: null });
    await expect(bootstrapManagerDevice()).resolves.toMatchObject({ ok: false });
  });
});

describe("managerHttp：鉴权、拆包与 401 重引导", () => {
  it("注入 Bearer 并按成功码拆包", async () => {
    setBootstrap("tok-1", okIdentity);
    await bootstrapManagerDevice();
    shared.plan = (config) => okResponse(config, { id: "p1" });

    const data = await managerHttp.get("/dishes/stores/s1/goods");
    expect(data).toEqual({ id: "p1" });
    expect(shared.sent[0]?.auth).toBe("Bearer tok-1");
  });

  it("业务失败码拒绝请求", async () => {
    setBootstrap("tok-1", okIdentity);
    await bootstrapManagerDevice();
    shared.plan = (config) => ({ config, data: { code: 500, message: "后端异常", data: null } });

    await expect(managerHttp.get("/x")).rejects.toThrow("后端异常");
  });

  it("401 → 重新 bootstrap → 带新 token 重试一次", async () => {
    setBootstrap("tok-old", okIdentity);
    await bootstrapManagerDevice();
    shared.bootstrap.mockReset();
    setBootstrap("tok-new", okIdentity);

    let attempt = 0;
    shared.plan = (config) => {
      attempt += 1;
      if (attempt === 1) throw httpError(401, config);
      return okResponse(config, { ok: true });
    };

    await expect(managerHttp.get("/x")).resolves.toEqual({ ok: true });
    expect(shared.bootstrap).toHaveBeenCalledTimes(1);
    expect(shared.sent).toHaveLength(2);
    expect(shared.sent[0]?.auth).toBe("Bearer tok-old");
    expect(shared.sent[1]?.auth).toBe("Bearer tok-new");
  });

  it("续期失败时不重试，防无限循环", async () => {
    setBootstrap("tok-old", okIdentity);
    await bootstrapManagerDevice();
    shared.bootstrap.mockReset();
    shared.bootstrap.mockResolvedValue({ token: null, identity: null });
    shared.plan = (config) => {
      throw httpError(401, config);
    };

    await expect(managerHttp.get("/x")).rejects.toBeTruthy();
    expect(shared.sent).toHaveLength(1);
  });
});
