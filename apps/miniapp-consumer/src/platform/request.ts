import Taro from "@tarojs/taro";

import {
  ConsumerApiError,
  consumerErrorMessage,
  type ConsumerAuthKind,
  type HttpAdapter,
} from "@restaurant/consumer-core";
import {
  SUCCESS_CODE,
} from "@restaurant/shared/constants";
import type {
  ApiResponse,
} from "@restaurant/shared";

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
let authKind: ConsumerAuthKind | null = null;
let onUnauthorized: (() => void) | null = null;
let onMemberUnauthorized: (() => void) | null = null;

/** 游客会话 401：壳层清游客凭据并回扫码页 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

/** 会员账号 401：壳层只清会员态，不打断当前桌会话与购物车 */
export function setMemberUnauthorizedHandler(handler: (() => void) | null): void {
  onMemberUnauthorized = handler;
}

function isConsumerAuthEndpoint(url: string): boolean {
  return url.includes("/consumer/auth/login") || url.includes("/consumer/auth/logout");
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
  // 令牌/认证类型是每次调用前同步设置的；必须在发起请求时快照，不能在响应回来后再读全局值，
  // 否则并发的游客轮询与会员请求会互相覆盖，会员 401 可能误清桌会话，或游客 401 误清会员态。
  const requestToken = authToken;
  const requestAuthKind = authKind;
  try {
    const res = await Taro.request<ApiResponse<T>>({
      url,
      method,
      data: body,
      timeout: TIMEOUT_MS,
      header: {
        "Content-Type": "application/json",
        ...(requestToken ? { Authorization: `Bearer ${requestToken}` } : {}),
      },
    });

    const status = res.statusCode;
    const payload = res.data as Partial<ApiResponse<T>> | undefined;
    const code = typeof payload?.code === "number" ? payload.code : -1;

    if (
      status === 401 &&
      !isConsumerAuthEndpoint(url) &&
      !url.includes("/consumer/qr/resolve") &&
      !url.includes("/consumer/stores")
    ) {
      if (requestAuthKind === "member") onMemberUnauthorized?.();
      else if (requestAuthKind === "guest") onUnauthorized?.();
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
    // 断网/超时没有 HTTP 响应：保留 status=0，供聊天控制器归类为网络失败并自动补发
    throw new ConsumerApiError("网络异常，请检查网络后重试", 50000, 0);
  }
}

export const httpAdapter: HttpAdapter = {
  setAuthToken(token) {
    authToken = token ?? "";
  },
  setAuthKind(kind) {
    authKind = kind;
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
