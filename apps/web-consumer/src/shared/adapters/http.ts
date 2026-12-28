import axios, { AxiosError } from 'axios'
import { SUCCESS_CODE } from '@restaurant/shared/constants'
import type { ApiResponse } from '@restaurant/shared'
import { ConsumerApiError, consumerErrorMessage, type HttpAdapter } from '@restaurant/consumer-core'

const client = axios.create({
  baseURL: '',
  timeout: 15_000,
})

let authToken = ''
let authKind: 'guest' | 'member' | 'inquiry' | null = null
let onUnauthorized: (() => void) | null = null

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler
}

function isConsumerAuthEndpoint(url: string): boolean {
  return url.includes('/consumer/auth/login') || url.includes('/consumer/auth/logout')
}

function toApiError(
  err: unknown,
  url: string,
  requestAuthKind: 'guest' | 'member' | 'inquiry' | null,
): ConsumerApiError {
  if (err instanceof ConsumerApiError) return err
  if (err instanceof AxiosError) {
    const status = err.response?.status ?? 0
    const body = err.response?.data as Partial<ApiResponse<unknown>> | undefined
    const code = typeof body?.code === 'number' ? body.code : -1
    const message =
      status === 0
        ? '网络异常，请检查网络后重试'
        : consumerErrorMessage(code > 0 ? code : undefined, body?.message)
    if (
      status === 401 &&
      requestAuthKind === 'guest' &&
      !isConsumerAuthEndpoint(url) &&
      !url.includes('/consumer/qr/resolve') &&
      !url.includes('/consumer/stores')
    ) {
      onUnauthorized?.()
    }
    // 网络断开/超时没有 HTTP 响应：保留 status=0，供聊天控制器区分网络失败并自动补发
    return new ConsumerApiError(message, code > 0 ? code : 50000, status)
  }
  return new ConsumerApiError('网络异常，请稍后重试', 50000, 0)
}

async function request<T>(
  method: 'get' | 'post' | 'patch' | 'delete',
  url: string,
  body?: unknown,
): Promise<T> {
  // 令牌/认证类型是每次调用前同步设置的；必须在发起请求时快照，不能在响应回来后再读全局值，
  // 否则并发的游客查询（轮询）与会员请求（我的订单）会互相覆盖，401 分派可能串到错误的处理方。
  const requestToken = authToken
  const requestAuthKind = authKind
  try {
    const res = await client.request<ApiResponse<T>>({
      method,
      url,
      data: body,
      headers: requestToken ? { Authorization: `Bearer ${requestToken}` } : undefined,
    })
    const payload = res.data
    if (payload.code !== SUCCESS_CODE) {
      throw new ConsumerApiError(
        consumerErrorMessage(payload.code, payload.message),
        payload.code,
        res.status,
      )
    }
    return payload.data as T
  } catch (err) {
    throw toApiError(err, url, requestAuthKind)
  }
}

export const httpAdapter: HttpAdapter = {
  setAuthToken(token) {
    authToken = token ?? ''
  },
  setAuthKind(kind) {
    authKind = kind
  },
  get<T>(path: string) {
    return request<T>('get', path)
  },
  post<T>(path: string, body?: unknown) {
    return request<T>('post', path, body)
  },
  patch<T>(path: string, body?: unknown) {
    return request<T>('patch', path, body)
  },
  delete<T>(path: string, query?: Record<string, string>) {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : ''
    return request<T>('delete', `${path}${qs}`)
  },
}
