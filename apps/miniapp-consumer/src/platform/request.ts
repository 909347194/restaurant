import Taro from "@tarojs/taro";

import { ConsumerApiError, consumerErrorMessage, type HttpAdapter } from "@restaurant/consumer-core";
import { SUCCESS_CODE, type ApiResponse } from "@restaurant/shared";

import { API_BASE_URL } from "@/shared/config/env";

/**
 * 微信/多端小程序通用 HTTP 适配器（Taro.request 本身跨端）。
 * 约定：
 * - 只替换 web-consumer 的 axios 传输层，不重复定义 API 路径与业务逻辑（都来自 @restaurant/consumer-core）；
 * - 与非 2xx 响应一样，业务 code !== SUCCESS_CODE 统一抛 ConsumerApiError；
 * - 401 时调用壳层注册的 onUnauthorized（游客会话失效 → 壳层重建游客会话）。
 */
const TIMEOUT_MS = 15_000;

let authToken = "";
let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

function joinUrl(base: string, path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  const normalizedBase = base.replace(/\/+$/, "");
  if (!normalizedBase) return path;
  return `${normalizedBase}${path.startsWith("/") ? path : `/${path}`}`;
}

function toQueryString(query: Record<string, string>): string {
  return Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

async function request<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const url = joinUrl(API_BASE_URL, path);
  try {
    const res = await Taro.request<ApiResponse<T>>({
      url,
      method,
      data: body,
      timeout: TIMEOUT_MS,
      header: {
        "Content-Type": "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    });

    const status = res.statusCode;
    const payload = res.data as Partial<ApiResponse<T>> | undefined;
    const code = typeof payload?.code === "number" ? payload.code : -1;

    if (status === 401 && !url.includes("/consumer/qr/resolve") && !url.includes("/consumer/stores")) {
      onUnauthorized?.();
    }

    if (status < 200 || status >= 300 || code !== SUCCESS_CODE) {
      const message =
        status === 401 && code <= 0
          ? "登录状态已失效，请重新进入"
          : consumerErrorMessage(code > 0 ? code : undefined, payload?.message);
      throw new ConsumerApiError(message, code > 0 ? code : 50000, status || 500);
    }

    return payload?.data as T;
  } catch (err) {
    if (err instanceof ConsumerApiError) throw err;
    throw new ConsumerApiError("网络异常，请检查网络后重试", 50000, 500);
  }
}

export const httpAdapter: HttpAdapter & { setAuthToken(token: string | null): void } = {
  setAuthToken(token) {
    authToken = token ?? "";
  },
  get<T>(path: string) {
    return request<T>("GET", path);
  },
  post<T>(path: string, body?: unknown) {
    return request<T>("POST", path, body);
  },
  patch<T>(path: string, body?: unknown) {
    return request<T>("PATCH", path, body);
  },
  delete<T>(path: string, query?: Record<string, string>) {
    const qs = query ? `?${toQueryString(query)}` : "";
    return request<T>("DELETE", `${path}${qs}`);
  },
};