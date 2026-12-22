import axios, { type AxiosRequestConfig } from "axios";
import { File, UploadType } from "expo-file-system";
import { ERROR_CODES, SUCCESS_CODE, type ApiResponse } from "@restaurant/shared";
import { env, logger } from "../config/env";
import { peekAccessToken, saveAccessToken } from "../auth/token-store";
import { ApiError, isTransientStatus, toApiError } from "./errors";

/**
 * HTTP 客户端（唯一的网络出口）。
 *
 * 五条硬约定：
 * 1. 只在这里碰 axios；业务模块只调 `http.get/post/...`，不自己 new axios；
 * 2. 统一拆包：`{ code, data, message }` 里 code !== 0 一律抛 ApiError，业务拿到的永远是 data；
 * 3. 401 只刷新一次并串行化（single-flight）：多个请求同时 401，只发一次 /auth/refresh，
 *    否则并发刷新会互相踢掉对方刚写入的令牌，表现为"随机掉线"；
 * 4. 刷新失败即判定会话失效并通知上层跳登录，绝不在请求层反复重试；
 * 5. withCredentials=true —— refresh token 只在 HttpOnly Cookie 里，靠原生 CookieJar 携带。
 */

export interface RequestOptions {
  /** 登录/刷新这类请求不带 Authorization，避免用旧令牌覆盖登录结果 */
  skipAuth?: boolean;
  /** query string（与 shared 的 ListXxxQuery 对齐，由 axios 序列化） */
  params?: Record<string, unknown>;
  /** 显式禁止刷新（刷新请求本身） */
  skipRefresh?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const instance = axios.create({
  baseURL: env.apiBaseUrl,
  timeout: 15_000,
  withCredentials: true,
  headers: { Accept: "application/json" },
});

type SessionExpiredHandler = (reason: "expired" | "invalid") => void;
let sessionExpiredHandler: SessionExpiredHandler | null = null;

/** 由会话层注册：拿到"刷新也救不回来"的判定后，清本地态并跳登录 */
export function setSessionExpiredHandler(handler: SessionExpiredHandler | null): void {
  sessionExpiredHandler = handler;
}

let refreshInFlight: Promise<string | null> | null = null;

/**
 * 用 HttpOnly Cookie 里的 refresh token 换新 access token。
 * 返回 null = 刷新被服务端拒绝（必须重新登录）；抛错 = 网络/服务端临时故障（保留登录态，稍后可重试）。
 */
function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  const task = (async () => {
    try {
      const res = await axios.post<ApiResponse<{ accessToken: string }>>(
        `${env.apiBaseUrl}/auth/refresh`,
        null,
        { withCredentials: true, timeout: 10_000, headers: { Accept: "application/json" } },
      );
      const token = res.data?.data?.accessToken;
      if (typeof token !== "string" || !token) return null;
      await saveAccessToken(token);
      return token;
    } catch (error) {
      const apiError = toApiError(error);
      if (apiError.transient) throw apiError;
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  refreshInFlight = task;
  return task;
}

function unwrap<T>(body: ApiResponse<T>): T {
  if (!body || typeof body !== "object") {
    throw new ApiError("响应格式异常，请稍后重试", { status: 0, transient: false });
  }
  if (body.code !== SUCCESS_CODE) {
    // 业务拒绝：HTTP 可能是 200，但语义上是失败，不可重试
    throw new ApiError(body.message?.trim() || "操作失败", {
      status: 200,
      code: body.code,
      transient: false,
    });
  }
  // 成功码下 data 可能合法为 null（例如登出、改密这类无返回体接口），
  // 因此这里不做 null 判断，把 null 交给调用方声明的 T（void 场景正好吃下）。
  return body.data as T;
}

async function send<T>(config: AxiosRequestConfig, accessToken: string | null): Promise<T> {
  const res = await instance.request<ApiResponse<T>>({
    ...config,
    headers: {
      ...config.headers,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
  return unwrap(res.data);
}

function notifySessionExpired(reason: "expired" | "invalid"): void {
  sessionExpiredHandler?.(reason);
}

async function request<T>(config: AxiosRequestConfig, options: RequestOptions = {}): Promise<T> {
  const baseConfig: AxiosRequestConfig = {
    ...config,
    ...(options.params ? { params: options.params } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
  };
  const token = options.skipAuth ? null : peekAccessToken();

  try {
    return await send<T>(baseConfig, token);
  } catch (raw) {
    const error = toApiError(raw);

    if (!error.isUnauthorized) throw error;

    if (options.skipAuth || options.skipRefresh) {
      notifySessionExpired("expired");
      throw error;
    }

    logger.debug("access token 失效，尝试刷新");

    let refreshed: string | null;
    try {
      refreshed = await refreshAccessToken();
    } catch (refreshError) {
      // 临时故障：保留登录态，把原始 401 抛给业务层由用户重试（不跳登录，避免误踢）
      logger.warn("刷新令牌暂时失败", refreshError);
      throw error;
    }

    if (!refreshed) {
      notifySessionExpired("expired");
      throw new ApiError("登录已过期，请重新登录", {
        status: 401,
        code: ERROR_CODES.TOKEN_EXPIRED,
        transient: false,
        cause: raw,
      });
    }

    try {
      return await send<T>(baseConfig, refreshed);
    } catch (retryRaw) {
      const retryError = toApiError(retryRaw);
      if (retryError.isUnauthorized) notifySessionExpired("expired");
      throw retryError;
    }
  }
}

export interface HttpRequestConfig {
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

/**
 * 原生二进制文件上传（expo-file-system 走原生上传，不把整张原图读成 Base64，避免 JS 内存峰值）：
 * - 仍遵守统一鉴权/刷新/拆包约定：401 时刷新一次令牌重试，失败通知会话失效；
 * - 只有 2xx 且业务码为 0 才算成功，其余抛出带后端 message 的 ApiError。
 */
async function uploadBinary<T>(
  path: string,
  file: File,
  mimeType: string,
  token: string | null,
): Promise<{ status: number; body: ApiResponse<T> | null }> {
  const url = `${env.apiBaseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  let result;
  try {
    result = await file.upload(url, {
      httpMethod: "POST",
      uploadType: UploadType.BINARY_CONTENT,
      headers: {
        Accept: "application/json",
        "Content-Type": mimeType,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      mimeType,
      sessionType: "foreground",
    });
  } catch (error) {
    throw new ApiError("上传失败，请检查网络后重试", { status: 0, transient: true, cause: error });
  }
  let body: ApiResponse<T> | null;
  try {
    body = JSON.parse(result.body) as ApiResponse<T>;
  } catch {
    body = null;
  }
  return { status: result.status, body };
}

async function uploadFile<T>(path: string, file: File, mimeType: string): Promise<T> {
  let response = await uploadBinary<T>(path, file, mimeType, peekAccessToken());
  if (response.status === 401) {
    let refreshed: string | null;
    try {
      refreshed = await refreshAccessToken();
    } catch {
      throw new ApiError("登录状态校验失败，请稍后重试", { status: 0, transient: true });
    }
    if (!refreshed) {
      notifySessionExpired("expired");
      throw new ApiError("登录已过期，请重新登录", {
        status: 401,
        code: ERROR_CODES.TOKEN_EXPIRED,
        transient: false,
      });
    }
    response = await uploadBinary<T>(path, file, mimeType, refreshed);
  }
  const { status, body } = response;
  if (status < 200 || status >= 300 || !body) {
    const message =
      body && typeof body.message === "string" && body.message.trim()
        ? body.message
        : `上传失败（HTTP ${status}）`;
    throw new ApiError(message, {
      status,
      code: body && typeof body.code === "number" ? body.code : undefined,
      transient: isTransientStatus(status),
    });
  }
  return unwrap(body);
}

export const http = {
  /** 原生二进制上传（门店群原图补传用）：body 为 File，Content-Type 为 mimeType */
  uploadFile,
  /**
   * multipart 表单上传（顾客接待图片用）：由调用方构造 FormData（React Native 的
   * `{ uri, name, type }` 附件），让 axios 自动生成 boundary；仍走统一鉴权、401 刷新与拆包。
   */
  uploadMultipart<T>(
    path: string,
    formData: FormData,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T> {
    return request<T>(
      { method: "POST", url: path, data: formData },
      { timeoutMs: options?.timeoutMs ?? 30_000, signal: options?.signal },
    );
  },
  get<T>(path: string, options?: RequestOptions & HttpRequestConfig): Promise<T> {
    return request<T>({ method: "GET", url: path, headers: options?.headers }, options);
  },
  post<T>(path: string, body?: unknown, options?: RequestOptions & HttpRequestConfig): Promise<T> {
    return request<T>({ method: "POST", url: path, data: body, headers: options?.headers }, options);
  },
  patch<T>(path: string, body?: unknown, options?: RequestOptions & HttpRequestConfig): Promise<T> {
    return request<T>({ method: "PATCH", url: path, data: body, headers: options?.headers }, options);
  },
  put<T>(path: string, body?: unknown, options?: RequestOptions & HttpRequestConfig): Promise<T> {
    return request<T>({ method: "PUT", url: path, data: body, headers: options?.headers }, options);
  },
  del<T>(
    path: string,
    body?: unknown,
    options?: RequestOptions & HttpRequestConfig,
  ): Promise<T> {
    return request<T>({ method: "DELETE", url: path, data: body, headers: options?.headers }, options);
  },
};
