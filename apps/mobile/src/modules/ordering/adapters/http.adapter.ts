import type { HttpAdapter } from "@restaurant/consumer-core";

import { http } from "@/src/core/http/client";

/**
 * consumer-core 的 HttpAdapter 实现（RN 版）。
 *
 * 两个必须处理的差异：
 * 1. 路径前缀：consumer-core 的 API 自带 `/api/v1/consumer`，而 App 的 http 实例
 *    baseURL 已经包含 `/api/v1`。不剥掉就变成 /api/v1/api/v1/... —— H5 端踩过这个坑。
 * 2. 令牌：顾客用的是**游客令牌**，与员工 access token 是两套身份。这里显式 skipAuth，
 *    把游客令牌塞进 Authorization 头，避免 http 拦截器误用员工令牌。
 */
const VERSION_PREFIX = /^\/api\/v1(?=\/|$)/;

function stripVersionPrefix(path: string): string {
  const stripped = path.replace(VERSION_PREFIX, "");
  return stripped.length > 0 ? stripped : "/";
}

export interface ConsumerHttpAdapter extends HttpAdapter {
  /** 由 consumer-core 在每次调用前注入当前游客令牌 */
  setAuthToken(token: string | null): void;
}

export function createConsumerHttpAdapter(): ConsumerHttpAdapter {
  let guestToken: string | null = null;

  const authHeaders = (): Record<string, string> | undefined =>
    guestToken ? { Authorization: `Bearer ${guestToken}` } : undefined;

  return {
    setAuthToken(token) {
      guestToken = token && token.length > 0 ? token : null;
    },
    get<T>(path: string): Promise<T> {
      return http.get<T>(stripVersionPrefix(path), { skipAuth: true, headers: authHeaders() });
    },
    post<T>(path: string, body?: unknown): Promise<T> {
      return http.post<T>(stripVersionPrefix(path), body, { skipAuth: true, headers: authHeaders() });
    },
    patch<T>(path: string, body?: unknown): Promise<T> {
      return http.patch<T>(stripVersionPrefix(path), body, { skipAuth: true, headers: authHeaders() });
    },
    delete<T>(path: string, query?: Record<string, string>): Promise<T> {
      return http.del<T>(stripVersionPrefix(path), {
        skipAuth: true,
        headers: authHeaders(),
        ...(query ? { params: query } : {}),
      });
    },
  };
}
