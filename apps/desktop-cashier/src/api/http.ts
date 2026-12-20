/**
 * 收银台统一请求层（Axios）：
 * - 请求拦截注入 `Authorization: Bearer <accessToken>`；
 * - 响应拆包 `{ code, data, message }`：成功取 data，失败 message 统一提示；
 * - 401：Cookie 静默续期并重试原请求一次（并发 401 单飞刷新）；
 * - 续期失败分级：会话确已失效（401）→ 清内存令牌并触发全局会话失效回调（回登录页）；
 *   瞬时故障（断网/超时/429/5xx）→ 保留登录态，只提示稍后重试，不把用户踢回登录页。
 *
 * 令牌模型：access 仅内存；refresh 由后端经 HttpOnly Cookie 下发（withCredentials）。
 */
import axios, { AxiosError, type AxiosRequestConfig } from "axios";
import {
  API_VERSION,
  ERROR_CODES,
  SUCCESS_CODE,
  type AccessTokenPayload,
  type ApiResponse,
} from "@restaurant/shared";
import { reportApiError } from "@/shared/feedback/api-error";
import { desktop, isDesktop } from "@/shared/bridge";
import { session } from "./session";

export class ApiError extends Error {
  readonly code: number;
  readonly status: number;
  /** true = 瞬时故障（网络/超时/429/5xx），不代表登录态失效，不触发清会话 */
  readonly transient: boolean;

  constructor(code: number, message: string, status: number, options?: { transient?: boolean }) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.transient = options?.transient ?? false;
  }
}

/** 是否为可重试的瞬时故障 */
export function isTransientError(err: unknown): boolean {
  return err instanceof ApiError && err.transient;
}

/** 生产构建通过 VITE_API_BASE_URL 指向云端服务；开发期留空走 Vite 代理（同源 /api） */
const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
const BASE_URL = `${API_BASE}/api/${API_VERSION}`;

const client = axios.create({ baseURL: BASE_URL, timeout: 15_000, withCredentials: true });
const bare = axios.create({ baseURL: BASE_URL, timeout: 15_000, withCredentials: true });

client.interceptors.request.use((config) => {
  const token = session.accessToken.value;
  if (token) config.headers.set("Authorization", `Bearer ${token}`);
  return config;
});

interface RetryableConfig extends AxiosRequestConfig {
  _retried?: boolean;
}

function isAuthEndpoint(url?: string): boolean {
  if (!url) return false;
  return url.includes("/auth/login") || url.includes("/auth/refresh") || url.includes("/auth/logout");
}

let refreshing: Promise<string> | null = null;
let sessionExpiredHandler: (() => void) | null = null;

/** 注册会话失效回调（由 main.ts 绑定 router 跳转登录页，避免请求层直接依赖路由） */
export function onSessionExpired(handler: () => void): void {
  sessionExpiredHandler = handler;
}

/**
 * 静默续期（单飞）：
 * - 桌面端（Electron）由主进程统一持有 refresh token 并负责轮换（含瞬时故障退避重试），
 *   渲染层只通过 IPC 取分级结果 { token, reason }，避免渲染层与打印桥并发刷新触发服务端重放检测；
 *   主进程判定 expired → 会话失效；transient → 抛瞬时错误，保留登录态；
 * - 纯浏览器调试环境仍走 HttpOnly Cookie 直连刷新。
 */
export function refreshSession(): Promise<string> {
  if (!refreshing) {
    refreshing = (async () => {
      if (isDesktop) {
        const result = await desktop.auth.refresh();
        if (result.token) {
          session.setAccessToken(result.token);
          return result.token;
        }
        if (result.reason === "transient") {
          throw new ApiError(-1, "网络异常，请稍后重试", 0, { transient: true });
        }
        throw new ApiError(ERROR_CODES.TOKEN_EXPIRED, "登录已失效，请重新登录", 401);
      }
      try {
        const res = await bare.post<ApiResponse<AccessTokenPayload>>("/auth/refresh");
        const envelope = res.data;
        const token = envelope.data?.accessToken;
        if (envelope.code !== SUCCESS_CODE || !token) {
          throw new ApiError(envelope.code, envelope.message || "登录已失效，请重新登录", res.status);
        }
        session.setAccessToken(token);
        return token;
      } catch (err) {
        if (err instanceof ApiError) throw err;
        const status = err instanceof AxiosError ? (err.response?.status ?? 0) : 0;
        if (status === 401) {
          throw new ApiError(ERROR_CODES.TOKEN_EXPIRED, "登录已失效，请重新登录", 401);
        }
        throw new ApiError(
          -1,
          status === 429 ? "操作过于频繁，请稍后重试" : "网络异常，请检查网络后重试",
          status,
          { transient: true },
        );
      }
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

function handleSessionExpired(): void {
  session.clear();
  sessionExpiredHandler?.();
}

function toApiError(err: unknown, fallbackMessage = "请求失败，请稍后重试"): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof AxiosError) {
    const status = err.response?.status ?? 0;
    const body = err.response?.data as Partial<ApiResponse<unknown>> | undefined;
    if (body && typeof body.code === "number") {
      return new ApiError(body.code, body.message || fallbackMessage, status);
    }
    if (err.code === "ECONNABORTED" || err.code === "ERR_NETWORK") {
      return new ApiError(-1, "网络连接失败，请检查网络或服务地址", status);
    }
    return new ApiError(status || -1, fallbackMessage, status);
  }
  return new ApiError(-1, fallbackMessage, 0);
}

client.interceptors.response.use(
  (res) => {
    const envelope = res.data as Partial<ApiResponse<unknown>> | undefined;
    if (envelope && typeof envelope.code === "number" && "data" in envelope) {
      if (envelope.code === SUCCESS_CODE) {
        res.data = envelope.data;
        return res;
      }
      const apiError = new ApiError(envelope.code, envelope.message ?? "", res.status);
      reportApiError(apiError.message);
      return Promise.reject(apiError);
    }
    return res;
  },
  async (err: AxiosError) => {
    const original = err.config as RetryableConfig | undefined;
    const status = err.response?.status;

    if (status === 401 && original && !original._retried && !isAuthEndpoint(original.url)) {
      original._retried = true;
      try {
        const accessToken = await refreshSession();
        original.headers = { ...(original.headers ?? {}), Authorization: `Bearer ${accessToken}` };
        return client.request(original);
      } catch (refreshError) {
        // 瞬时故障（断网/超时/限流/5xx）：保留登录态，只提示，网络恢复后用户重试即可
        if (isTransientError(refreshError)) {
          reportApiError(refreshError instanceof Error ? refreshError.message : "网络异常，请稍后重试");
          return Promise.reject(refreshError);
        }
        handleSessionExpired();
        return Promise.reject(new ApiError(ERROR_CODES.TOKEN_EXPIRED, "登录已失效，请重新登录", 401));
      }
    }

    const apiError = toApiError(err);
    if (status === 401 && !isAuthEndpoint(original?.url)) {
      handleSessionExpired();
    } else {
      reportApiError(apiError.message);
    }
    return Promise.reject(apiError);
  },
);

/** 类型化请求方法：返回值已是拆包后的 data */
export const http = {
  get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    return client.get<T>(url, config).then((r) => r.data);
  },
  post<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return client.post<T>(url, body, config).then((r) => r.data);
  },
  patch<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return client.patch<T>(url, body, config).then((r) => r.data);
  },
  put<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return client.put<T>(url, body, config).then((r) => r.data);
  },
  delete<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    return client.delete<T>(url, config).then((r) => r.data);
  },
};

/** 可被独立窗口注入的 client 形状（设备凭证走 auth:bootstrap，复用同一拆包语义） */
export type HttpClient = Pick<typeof http, "get" | "post" | "patch" | "put" | "delete">;
