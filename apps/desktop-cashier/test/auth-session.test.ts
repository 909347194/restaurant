/**
 * 主进程会话服务 AuthSession 单测（electron 依赖用内存替身）：
 * - 持久化：loginAt 随会话落盘、登出/清会话一并删除、文件权限 0600、safeStorage 不可用降级明文；
 * - 登出：主进程带 Cookie 调 /auth/logout 吊销 refresh token 后清本地；
 * - 续期分级：401 → expired（清会话）；网络异常 / 5xx → transient（退避重试后保留会话）；成功轮换不触发吊销；
 * - 重新登录/解锁换新令牌 → 自动吊销被替换的旧 refresh token；
 * - 身份快照：/auth/me 下发的门店、角色与权限码随 auth:bootstrap 交给独立窗口做自检。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value, "utf8"),
    decryptString: (buffer: Buffer) => buffer.toString("utf8"),
  },
  session: { defaultSession: { cookies: { get: async () => [] } } },
}));

import { AuthSession } from "../electron/services/auth-session";

const SERVER = "http://api.test";

type FetchCall = { url: string; init?: RequestInit };

function makeFetch(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  const calls: FetchCall[] = [];
  const impl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  };
  return { impl: impl as unknown as typeof fetch, calls };
}

function cookieHeader(init?: RequestInit): string {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  return headers.cookie ?? "";
}

describe("AuthSession", () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "auth-session-test-"));
    filePath = join(dir, "auth-session.json");
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  function make(handler: (url: string, init?: RequestInit) => Promise<Response>) {
    const { impl, calls } = makeFetch(handler);
    const session = new AuthSession({ getServerUrl: () => SERVER, filePath, fetchImpl: impl, warn: () => undefined });
    return { session, calls };
  }

  it("登录起点 loginAt 随会话落盘（重启不丢），清会话时一并删除", () => {
    const { session } = make(async () => new Response(null, { status: 404 }));
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    session.markLogin(1_700_000_000_000);

    const persisted = JSON.parse(readFileSync(filePath, "utf8"));
    expect(persisted.loginAt).toBe(1_700_000_000_000);
    expect(persisted.refreshToken).toEqual({ value: "token-1", encrypted: false });

    // 模拟应用重启：新实例读回同一登录起点
    const { session: restarted } = make(async () => new Response(null, { status: 404 }));
    expect(restarted.getLoginAt()).toBe(1_700_000_000_000);
    expect(restarted.isAuthenticated()).toBe(true);

    restarted.clear();
    const { session: afterClear } = make(async () => new Response(null, { status: 404 }));
    expect(afterClear.getLoginAt()).toBeNull();
    expect(afterClear.isAuthenticated()).toBe(false);
  });

  // Windows 没有 POSIX 权限位（chmod 0o600 实际不改变读回的 mode），仅在类 Unix 平台断言
  it.skipIf(process.platform === "win32")("会话文件权限收紧为 0600", () => {
    const { session } = make(async () => new Response(null, { status: 404 }));
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
  });

  it("logout：主进程带 Cookie 调 /auth/logout 吊销 refresh token，并清空本地会话与 loginAt", async () => {
    const { session, calls } = make(async () => new Response(JSON.stringify({ code: 0, data: null }), { status: 200 }));
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    session.markLogin(123);

    await session.logout();

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${SERVER}/api/v1/auth/logout`);
    expect(calls[0]!.init?.method).toBe("POST");
    expect(cookieHeader(calls[0]!.init)).toBe("rm_refresh_token=token-1");
    expect(session.isAuthenticated()).toBe(false);
    expect(session.getLoginAt()).toBeNull();
    const persisted = JSON.parse(readFileSync(filePath, "utf8"));
    expect(persisted.refreshToken).toBeUndefined();
    expect(persisted.loginAt).toBeUndefined();
  });

  it("logout：服务端不可达（网络异常）也必须清空本地会话", async () => {
    const { session } = make(async () => {
      throw new TypeError("fetch failed");
    });
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    await session.logout();
    expect(session.isAuthenticated()).toBe(false);
    expect(session.getLoginAt()).toBeNull();
  });

  it("续期成功：轮换落盘新 refresh token，不额外调用 /auth/logout", async () => {
    const { session, calls } = make(async (url) => {
      if (url.endsWith("/auth/refresh")) {
        return new Response(JSON.stringify({ code: 0, data: { accessToken: "new.access.token" } }), {
          status: 200,
          headers: { "set-cookie": "rm_refresh_token=token-2; Path=/; HttpOnly" },
        });
      }
      return new Response(JSON.stringify({ code: 0, data: null }), { status: 200 });
    });
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    calls.length = 0;

    const result = await session.refresh();
    expect(result).toEqual({ token: "new.access.token", reason: "ok" });
    expect(calls.map((c) => c.url)).toEqual([`${SERVER}/api/v1/auth/refresh`]);
    expect(JSON.parse(readFileSync(filePath, "utf8")).refreshToken.value).toBe("token-2");
  });

  it("续期 401：返回 expired 并清本地会话", async () => {
    const { session } = make(async () => new Response(JSON.stringify({ code: 401, message: "失效" }), { status: 401 }));
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });

    const result = await session.refresh();
    expect(result).toEqual({ token: null, reason: "expired" });
    expect(session.isAuthenticated()).toBe(false);
  });

  it("续期遇 5xx：退避重试 2 次后返回 transient，不清会话", async () => {
    vi.useFakeTimers();
    const { session, calls } = make(async () => new Response("upstream down", { status: 503 }));
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    calls.length = 0;

    const promise = session.refresh();
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await promise;

    expect(result).toEqual({ token: null, reason: "transient" });
    expect(calls).toHaveLength(3);
    expect(session.isAuthenticated()).toBe(true);
  });

  it("续期遇网络异常：返回 transient，保留 refresh token 等网络恢复", async () => {
    vi.useFakeTimers();
    const { session, calls } = make(async () => {
      throw new TypeError("fetch failed");
    });
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });
    calls.length = 0;

    const promise = session.refresh();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await promise).toEqual({ token: null, reason: "transient" });
    expect(session.isAuthenticated()).toBe(true);
  });

  it("身份快照：/auth/me 的门店、角色与权限码随 getIdentity 返回，供独立窗口自检", async () => {
    const { session, calls } = make(async (url) => {
      if (url.endsWith("/auth/refresh")) {
        return new Response(JSON.stringify({ code: 0, data: { accessToken: "a.b.c" } }), { status: 200 });
      }
      if (url.endsWith("/auth/me")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              id: "u1",
              employeeNo: "E001",
              name: "张店长",
              storeId: "store-1",
              roles: ["STORE_MANAGER"],
              permissions: ["menu:store:write", "menu:price:write"],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
    });
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=token-1; Path=/; HttpOnly"] });

    const identity = await session.getIdentity();
    expect(identity).toEqual({
      storeId: "store-1",
      name: "张店长",
      employeeNo: "E001",
      roles: ["STORE_MANAGER"],
      permissions: ["menu:store:write", "menu:price:write"],
    });
    expect(calls.some((c) => c.url.endsWith("/auth/me"))).toBe(true);
  });

  it("重新登录/解锁换到新的 refresh token：自动吊销被替换的旧 token（不留孤儿会话）", async () => {
    const { session, calls } = make(async () => new Response(JSON.stringify({ code: 0, data: null }), { status: 200 }));
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=old-family; Path=/; HttpOnly"] });
    session.captureFromResponseHeaders({ "set-cookie": ["rm_refresh_token=new-family; Path=/; HttpOnly"] });
    // revokeToken 是 fire-and-forget：等待微任务排空
    await vi.waitFor(() => expect(calls.some((c) => c.url.endsWith("/auth/logout"))).toBe(true));

    const logoutCall = calls.find((c) => c.url.endsWith("/auth/logout"))!;
    expect(cookieHeader(logoutCall.init)).toBe("rm_refresh_token=old-family");
    expect(session.isAuthenticated()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, "utf8")).refreshToken.value).toBe("new-family");
  });
});