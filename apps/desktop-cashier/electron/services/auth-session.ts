/**
 * 主进程会话服务：refresh token 的唯一持有者（打印桥与渲染层共用）。
 *
 * 为什么由主进程持有：
 * - 云端 refresh token 是 HttpOnly Cookie（SameSite=lax、path=/api/v1/auth），打包后渲染层从
 *   app:// 或 file:// 加载属于跨站请求，浏览器不会带上 Cookie；且 refresh token 每次刷新即轮换，
 *   渲染层与打印桥并发刷新会触发重放检测、把整个会话家族吊销。
 * - 因此主进程统一：捕获（登录/刷新响应的 Set-Cookie 或会话 Cookie 罐）→ safeStorage 加密落盘
 *   → 单飞刷新（新 token 立即落盘）→ 把 access token 分发给渲染层与打印桥。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, safeStorage, session } from "electron";
import {
  API_VERSION,
  SUCCESS_CODE,
  type AccessTokenPayload,
  type ApiResponse,
  type AuthUser,
  type PermissionCode,
  type RoleCode,
} from "@restaurant/shared";
import type { AuthRefreshResult } from "@ipc/ipc";

/** 与云端 refresh-token.cookie.ts 约定一致 */
export const REFRESH_TOKEN_COOKIE = "rm_refresh_token";

/**
 * 主进程身份快照：打印桥只需 storeId/name，独立窗口（店长工作台）还需要角色与权限码自检。
 * 全部来自 /auth/me 的服务端下发，是短期凭证的一部分；不含 refresh token。
 */
export interface AuthIdentity {
  storeId: string | null;
  name: string;
  employeeNo: string;
  roles: RoleCode[];
  permissions: PermissionCode[];
}

export interface AuthSessionLike {
  isAuthenticated(): boolean;
  getAccessToken(): Promise<string | null>;
  getIdentity(): Promise<AuthIdentity | null>;
  invalidateAccessToken(): void;
  onChange(listener: () => void): () => void;
}

interface PersistedToken {
  value: string;
  encrypted: boolean;
}

interface PersistedAuthFile {
  version: 1;
  refreshToken?: PersistedToken;
  /**
   * 最近一次「登录成功」的时间戳（毫秒）。16 小时最长会话时钟由主进程持有并随会话落盘：
   * 渲染层 sessionStorage 在应用重启后为空，会把时钟重置为 now，等于重启即可无限续命；
   * 解锁（unlockWithPassword）不刷新该时间，只有真正重新登录才刷新。登出/清会话时一并删除。
   */
  loginAt?: number;
}

/** 瞬时故障（断网/超时/429/5xx）退避重试间隔（毫秒） */
const REFRESH_RETRY_DELAYS = [300, 800] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AuthSessionOptions {
  getServerUrl: () => string;
  filePath?: string;
  fetchImpl?: typeof fetch;
  /** 安全降级告警（如 safeStorage 不可用而明文落盘），由主进程注入日志器 */
  warn?: (message: string) => void;
}

/** 从 Set-Cookie 头里取 refresh token：undefined=没有该 Cookie，""=被清除，其他=新值 */
export function extractRefreshCookie(
  setCookie: string | string[] | null | undefined,
): string | undefined {
  if (!setCookie) return undefined;
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  let found: string | undefined;
  for (const raw of list) {
    const first = raw.split(";")[0]?.trim() ?? "";
    if (!first.startsWith(`${REFRESH_TOKEN_COOKIE}=`)) continue;
    const value = first.slice(REFRESH_TOKEN_COOKIE.length + 1).trim();
    found = value ? decodeURIComponent(value) : "";
  }
  return found;
}

/** 从响应头对象（大小写不定）里提取 Set-Cookie 并解析 */
export function extractRefreshCookieFromHeaders(
  headers: Record<string, string[] | string> | undefined,
): string | undefined {
  if (!headers) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "set-cookie") return extractRefreshCookie(value);
  }
  return undefined;
}

/** 解出 JWT exp（毫秒）；解不出按 5 分钟保守缓存 */
export function tokenExpiry(token: string, now: number = Date.now()): number {
  try {
    const part = token.split(".")[1];
    if (!part) return now + 5 * 60_000;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { exp?: unknown };
    if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) {
      return payload.exp * 1000 - 60_000;
    }
  } catch {
    // ignore malformed token
  }
  return now + 5 * 60_000;
}

export class AuthSession implements AuthSessionLike {
  private readonly getServerUrl: () => string;
  private readonly fetchImpl: typeof fetch;
  private readonly filePath: string;
  private readonly warn: (message: string) => void;
  private refreshToken: string | null = null;
  private accessToken: string | null = null;
  private accessExpiresAt = 0;
  private identity: AuthIdentity | null = null;
  private loginAtMs: number | null = null;
  private refreshing: Promise<AuthRefreshResult> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(options: AuthSessionOptions) {
    this.getServerUrl = options.getServerUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.warn = options.warn ?? ((message) => console.warn(message));
    this.filePath = options.filePath ?? join(app.getPath("userData"), "auth-session.json");
    this.load();
  }

  isAuthenticated(): boolean {
    return Boolean(this.refreshToken);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // 监听器异常不影响会话状态
      }
    }
  }

  private baseUrl(): string {
    return this.getServerUrl().replace(/\/+$/, "");
  }

  private apiUrl(path: string): string {
    return `${this.baseUrl()}/api/${API_VERSION}${path}`;
  }

  // ---------- 持久化（safeStorage 加密） ----------

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedAuthFile>;
      const token = parsed.refreshToken;
      if (!token) return;
      if (!token.encrypted) {
        this.refreshToken = token.value || null;
      } else if (safeStorage.isEncryptionAvailable()) {
        const plain = safeStorage.decryptString(Buffer.from(token.value, "base64"));
        this.refreshToken = plain || null;
      }
      // loginAt 只跟随有效会话生效：没有会话的孤立时间戳没有意义
      if (this.refreshToken && typeof parsed.loginAt === "number" && Number.isFinite(parsed.loginAt)) {
        this.loginAtMs = parsed.loginAt;
      }
    } catch {
      this.refreshToken = null;
      this.loginAtMs = null;
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const data: PersistedAuthFile = { version: 1 };
      if (this.loginAtMs !== null) data.loginAt = this.loginAtMs;
      if (this.refreshToken) {
        if (safeStorage.isEncryptionAvailable()) {
          data.refreshToken = {
            value: safeStorage.encryptString(this.refreshToken).toString("base64"),
            encrypted: true,
          };
        } else {
          // 明文落盘是安全降级：必须显式告警，让运维尽快修复 safeStorage 环境（README 承诺）
          this.warn("[auth-session] safeStorage 不可用，refresh token 明文落盘（降级，请尽快恢复系统凭据加密）");
          data.refreshToken = { value: this.refreshToken, encrypted: false };
        }
      }
      // 文件含 refresh token（即便加密也是凭据密文）：仅当前系统用户可读写
      writeFileSync(this.filePath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
      // mode 只在新建文件时生效：已存在文件（或旧版本遗留的 644）显式收紧
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        // Windows 等不支持 POSIX 权限语义的环境忽略
      }
    } catch {
      // 落盘失败不阻断当前会话（内存中仍可用）
    }
  }

  // ---------- 登录时间（16 小时最长会话时钟） ----------

  /** 记录登录成功时间（仅真实登录时调用；解锁/续期/重启都不改） */
  markLogin(at: number = Date.now()): void {
    this.loginAtMs = Number.isFinite(at) ? at : Date.now();
    this.persist();
  }

  getLoginAt(): number | null {
    return this.loginAtMs;
  }

  // ---------- 捕获 refresh token ----------

  /** 处理登录/刷新/登出响应头里的 Set-Cookie（由主进程 webRequest 钩子调用） */
  captureFromResponseHeaders(headers: Record<string, string[] | string> | undefined): boolean {
    const token = extractRefreshCookieFromHeaders(headers);
    if (token === undefined) return false;
    if (token === "") {
      this.clear();
      return false;
    }
    this.setRefreshToken(token);
    return true;
  }

  /** 登录成功后兜底：从 Electron 会话 Cookie 罐读取 refresh token */
  async captureFromCookieJar(): Promise<boolean> {
    try {
      const url = this.apiUrl("/auth");
      const cookies = await session.defaultSession.cookies.get({ url });
      const found = cookies.find((cookie) => cookie.name === REFRESH_TOKEN_COOKIE);
      if (found?.value) {
        this.setRefreshToken(found.value);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  private setRefreshToken(token: string, options?: { rotated?: boolean }): void {
    if (token === this.refreshToken) return;
    const previous = this.refreshToken;
    this.refreshToken = token;
    this.accessToken = null;
    this.accessExpiresAt = 0;
    this.identity = null;
    this.persist();
    this.emit();
    // 换成了全新的令牌家族（重新登录 / 解锁换新会话）：旧 token 若仍有效，顺手向服务端吊销，避免遗留孤儿会话；
    // 续期轮换（rotated）时旧 token 已由服务端吊销，不再重复调用
    if (previous && !options?.rotated) void this.revokeToken(previous);
  }

  clear(): void {
    const had = Boolean(this.refreshToken) || this.loginAtMs !== null;
    this.refreshToken = null;
    this.accessToken = null;
    this.accessExpiresAt = 0;
    this.identity = null;
    this.loginAtMs = null;
    if (had) {
      this.persist();
      this.emit();
    }
  }

  /** 主动吊销服务端 refresh token（带 Cookie 直连；失败静默，不阻断本地清理） */
  private async revokeToken(token: string): Promise<void> {
    try {
      await this.fetchImpl(this.apiUrl("/auth/logout"), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${REFRESH_TOKEN_COOKIE}=${encodeURIComponent(token)}`,
        },
        body: "{}",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // 断网等场景：服务端吊销失败也只能放弃，本地仍按登出处理
    }
  }

  /**
   * 退出登录：渲染层跨站请求天然带不上 refresh Cookie，必须在主进程代它调用 /auth/logout
   * （服务端吊销当前 refresh token 并清 Cookie），然后无论服务端是否成功都清空本地会话与 loginAt。
   */
  async logout(): Promise<void> {
    const token = this.refreshToken;
    if (token) await this.revokeToken(token);
    this.clear();
  }

  // ---------- 令牌刷新（单飞 + 轮换落盘） ----------

  invalidateAccessToken(): void {
    this.accessToken = null;
    this.accessExpiresAt = 0;
  }

  async getAccessToken(): Promise<string | null> {
    if (!this.refreshToken) return null;
    if (this.accessToken && Date.now() < this.accessExpiresAt) return this.accessToken;
    const result = await this.refresh();
    return result.token;
  }

  /**
   * 续期（单飞）：并发调用共享同一个 Promise；返回分级结果而不是简单 null：
   * - expired：服务端确已吊销/过期（401、Cookie 被清）→ 已清本地会话，调用方应回登录页；
   * - transient：断网/超时/429/5xx，已退避重试仍失败 → 保留登录态，调用方只提示稍后重试。
   */
  refresh(): Promise<AuthRefreshResult> {
    if (!this.refreshToken) return Promise.resolve({ token: null, reason: "expired" });
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<AuthRefreshResult> {
    const token = this.refreshToken;
    if (!token) return { token: null, reason: "expired" };
    for (let attempt = 0; ; attempt += 1) {
      const result = await this.refreshOnce(token);
      if (result.reason !== "transient" || attempt >= REFRESH_RETRY_DELAYS.length) return result;
      await sleep(REFRESH_RETRY_DELAYS[attempt]!);
    }
  }

  private async refreshOnce(token: string): Promise<AuthRefreshResult> {
    try {
      const response = await this.fetchImpl(this.apiUrl("/auth/refresh"), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // 主进程手工带 Cookie：不受浏览器 SameSite 跨站限制
          cookie: `${REFRESH_TOKEN_COOKIE}=${encodeURIComponent(token)}`,
        },
        body: "{}",
        signal: AbortSignal.timeout(10_000),
      });

      // 轮换：每次刷新服务端都会下发新 Cookie，必须立即落盘，否则下次用旧值触发重放检测
      const rotated = extractRefreshCookie(response.headers.getSetCookie?.() ?? response.headers.get("set-cookie"));
      if (rotated !== undefined) {
        if (rotated === "") {
          this.clear();
          return { token: null, reason: "expired" };
        }
        this.setRefreshToken(rotated, { rotated: true });
      }

      if (!response.ok) {
        if (response.status === 401) {
          this.clear();
          return { token: null, reason: "expired" };
        }
        // 429 / 5xx：瞬时故障，保留登录态，交给上层退避重试
        return { token: null, reason: "transient" };
      }
      let body: Partial<ApiResponse<AccessTokenPayload>>;
      try {
        body = (await response.json()) as Partial<ApiResponse<AccessTokenPayload>>;
      } catch {
        return { token: null, reason: "transient" };
      }
      const accessToken = body.data?.accessToken;
      if (body.code !== SUCCESS_CODE || !accessToken) {
        this.clear();
        return { token: null, reason: "expired" };
      }
      this.accessToken = accessToken;
      this.accessExpiresAt = tokenExpiry(accessToken);
      return { token: accessToken, reason: "ok" };
    } catch {
      // 网络异常 / 超时：不当成会话失效，保留 refresh token 等网络恢复后再续
      return { token: null, reason: "transient" };
    }
  }

  // ---------- 身份（storeId 用于打印客户端注册） ----------

  async getIdentity(force = false): Promise<AuthIdentity | null> {
    if (this.identity && !force) return this.identity;
    const token = await this.getAccessToken();
    if (!token) return null;
    const identity = await this.fetchIdentity(token);
    if (identity) {
      this.identity = identity;
      return identity;
    }
    // 令牌可能刚好过期：刷新一次再试
    this.invalidateAccessToken();
    const retried = await this.refresh();
    if (!retried.token) return null;
    const again = await this.fetchIdentity(retried.token);
    if (again) this.identity = again;
    return again;
  }

  private async fetchIdentity(token: string): Promise<AuthIdentity | null> {
    try {
      const response = await this.fetchImpl(this.apiUrl("/auth/me"), {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as Partial<ApiResponse<AuthUser>>;
      if (body.code !== SUCCESS_CODE || !body.data) return null;
      return {
        storeId: body.data.storeId ?? null,
        name: body.data.name,
        employeeNo: body.data.employeeNo,
        roles: body.data.roles,
        // /auth/me 下发的 permissions 是有效权限码（与后端 requirePermission 同源）
        permissions: (body.data.permissions ?? []) as PermissionCode[],
      };
    } catch {
      return null;
    }
  }
}
