/**
 * Web 管理后台统一请求层（Axios）。
 *
 * 语义（《客户端工程规范》§3.3 / §7）：
 * - 请求拦截：注入 `Authorization: Bearer <accessToken>`；
 * - 响应拆包 `{ code, data, message }`：成功取 data；失败时 data 为空、
 *   直接把 message 统一提示给用户（reportApiError），调用方按 code 处理特殊分支；
 * - 401：用 HttpOnly Cookie 里的 refresh token 续期并重试原请求一次
 *   （并发 401 单飞刷新；refresh token 对 JS 不可见，不读写、不拼接）；
 * - 续期失败：清内存令牌并回登录页（带 redirect 回跳）。
 *
 * 令牌模型：
 * - access token：仅内存（session.ts），页面刷新后靠启动时静默续期恢复；
 * - refresh token：HttpOnly Cookie，仅随 /api/{version}/auth 路径自动携带。
 */
import axios, { AxiosError, type AxiosRequestConfig } from 'axios'
import {
  API_VERSION,
  ERROR_CODES,
  SUCCESS_CODE,
  type AccessTokenPayload,
  type ApiResponse,
} from '@restaurant/shared'
import { reportApiError } from '@/shared/feedback/api-error'
import { session } from './session'

/** 请求层抛出的统一错误：message 就是后端下发的可读提示，直接给用户看 */
export class ApiError extends Error {
  readonly code: number
  readonly status: number
  /** true = 瞬时故障（网络抖动 / 429 限流 / 5xx），不代表登录态失效，不触发清会话 */
  readonly transient: boolean
  constructor(code: number, message: string, status: number, options?: { transient?: boolean }) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.transient = options?.transient ?? false
  }
}

/** 判断错误是否为可重试的瞬时故障（路由守卫等调用方按需使用） */
export function isTransientError(err: unknown): boolean {
  return err instanceof ApiError && err.transient
}

const BASE_URL = `/api/${API_VERSION}`

/** 业务请求实例（挂拦截器）；withCredentials 让浏览器带上 refresh token Cookie */
const client = axios.create({ baseURL: BASE_URL, timeout: 15_000, withCredentials: true })

/** 裸实例：只用于刷新令牌，不走拦截器，避免递归续期 */
const bare = axios.create({ baseURL: BASE_URL, timeout: 15_000, withCredentials: true })

client.interceptors.request.use((config) => {
  const token = session.accessToken.value
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`)
  }
  return config
})

interface RetryableConfig extends AxiosRequestConfig {
  _retried?: boolean
}

/** 哪些接口的 401 不该触发续期（登录失败、续期失败本身就是终态） */
function isAuthEndpoint(url?: string): boolean {
  if (!url) return false
  return url.includes('/auth/login') || url.includes('/auth/refresh') || url.includes('/auth/logout')
}

let refreshing: Promise<string> | null = null

/** 瞬时故障的退避重试间隔（毫秒）：覆盖网络抖动、短暂 429/5xx */
const REFRESH_RETRY_DELAYS = [300, 800] as const
/** 跨标签续期互斥锁名（Web Locks API：同源所有标签页共享） */
const REFRESH_LOCK_NAME = 'restaurant:auth-refresh'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** access token 更新钩子（如 socket 握手凭证同步）：由消费方在模块加载时注册，避免请求层反向依赖业务模块 */
let tokenRefreshedHandler: ((token: string) => void) | null = null
export function onAccessTokenRefreshed(handler: ((token: string) => void) | null): void {
  tokenRefreshedHandler = handler
}

/**
 * 单次续期请求。
 * 失败分级：
 * - 401（或响应包业务失败）→ 会话失效（非 transient）；
 * - 网络错误 / 超时 / 429 / 5xx → 瞬时故障（transient），不清登录态。
 */
async function requestRefreshOnce(): Promise<string> {
  let res
  try {
    res = await bare.post<ApiResponse<AccessTokenPayload>>('/auth/refresh')
  } catch (err) {
    const status = err instanceof AxiosError ? (err.response?.status ?? 0) : 0
    if (status === 401) {
      throw new ApiError(ERROR_CODES.TOKEN_EXPIRED, '登录已失效，请重新登录', 401)
    }
    const message =
      status === 429 ? '操作过于频繁，请稍后重试' : '网络异常，请检查网络后重试'
    throw new ApiError(-1, message, status, { transient: true })
  }
  const envelope = res.data
  const token = envelope.data?.accessToken
  if (envelope.code !== SUCCESS_CODE || !token) {
    throw new ApiError(envelope.code, envelope.message || '登录已失效，请重新登录', res.status)
  }
  return token
}

async function doRefresh(): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestRefreshOnce()
    } catch (err) {
      if (isTransientError(err) && attempt < REFRESH_RETRY_DELAYS.length) {
        await sleep(REFRESH_RETRY_DELAYS[attempt]!)
        continue
      }
      throw err
    }
  }
}

/**
 * 静默续期（单飞 + 跨标签互斥 + 瞬时故障退避重试）：
 * - 同标签并发 401 共享同一个 Promise（单飞）；
 * - 多标签页同时续期用 Web Locks 串行化：后拿到锁的标签等前一个标签完成 Cookie 轮换后再发请求，
 *   避免多个标签拿同一个旧 refresh token 并发刷新触发服务端重放检测、整族令牌被吊销；
 * - 网络抖动 / 429 / 5xx 退避重试，仍失败抛 transient 错误（不清登录态）；401 才视为会话失效。
 */
export function refreshSession(): Promise<string> {
  if (!refreshing) {
    const run = async (): Promise<string> => {
      const token = await doRefresh()
      session.setAccessToken(token)
      tokenRefreshedHandler?.(token)
      return token
    }
    refreshing = (async () => {
      const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined
      if (locks?.request) {
        return locks.request(REFRESH_LOCK_NAME, run)
      }
      return run()
    })().finally(() => {
      refreshing = null
    })
  }
  return refreshing
}

/** 续期失败：清内存令牌，回登录页（保留当前地址便于登录后回跳） */
function handleSessionExpired(): void {
  session.clear()
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    const redirect = encodeURIComponent(window.location.pathname + window.location.search)
    window.location.assign(`/login?redirect=${redirect}`)
  }
}

function toApiError(err: unknown, fallbackMessage = '请求失败，请稍后重试'): ApiError {
  if (err instanceof ApiError) return err
  if (err instanceof AxiosError) {
    const status = err.response?.status ?? 0
    const body = err.response?.data as Partial<ApiResponse<unknown>> | undefined
    if (body && typeof body.code === 'number') {
      return new ApiError(body.code, body.message || fallbackMessage, status)
    }
    return new ApiError(status || -1, fallbackMessage, status)
  }
  return new ApiError(-1, fallbackMessage, 0)
}

client.interceptors.response.use(
  (res) => {
    const envelope = res.data as Partial<ApiResponse<unknown>> | undefined
    if (envelope && typeof envelope.code === 'number' && 'data' in envelope) {
      if (envelope.code === SUCCESS_CODE) {
        // 拆包：成功时调用方直接拿到 data
        res.data = envelope.data
        return res
      }
      const apiError = new ApiError(envelope.code, envelope.message ?? '', res.status)
      reportApiError(apiError.message)
      return Promise.reject(apiError)
    }
    return res
  },
  async (err: AxiosError) => {
    const original = err.config as RetryableConfig | undefined
    const status = err.response?.status

    // 401：Cookie 续期并重试原请求一次（单飞刷新，并发 401 只续一次）
    if (status === 401 && original && !original._retried && !isAuthEndpoint(original.url)) {
      original._retried = true
      try {
        const accessToken = await refreshSession()
        original.headers = { ...(original.headers ?? {}), Authorization: `Bearer ${accessToken}` }
        return client.request(original)
      } catch (refreshError) {
        // 瞬时故障（断网/限流/5xx）：保留登录态，只提示，等恢复后用户重试
        if (isTransientError(refreshError)) {
          reportApiError(refreshError instanceof Error ? refreshError.message : '网络异常，请检查网络后重试')
          return Promise.reject(refreshError)
        }
        handleSessionExpired()
        return Promise.reject(new ApiError(ERROR_CODES.TOKEN_EXPIRED, '登录已失效，请重新登录', 401))
      }
    }

    const apiError = toApiError(err)
    if (status === 401 && !isAuthEndpoint(original?.url)) {
      handleSessionExpired()
    } else {
      // 业务失败：data 为空，message 统一提示给用户
      reportApiError(apiError.message)
    }
    return Promise.reject(apiError)
  },
)

/** 类型化请求方法：返回值已是拆包后的 data */
export const http = {
  get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    return client.get<T>(url, config).then((r) => r.data)
  },
  post<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return client.post<T>(url, body, config).then((r) => r.data)
  },
  put<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return client.put<T>(url, body, config).then((r) => r.data)
  },
  patch<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return client.patch<T>(url, body, config).then((r) => r.data)
  },
  delete<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    return client.delete<T>(url, config).then((r) => r.data)
  },
}
