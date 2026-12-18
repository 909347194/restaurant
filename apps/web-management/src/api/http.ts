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
  constructor(code: number, message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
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

/**
 * 静默续期（单飞）：用 Cookie 中的 refresh token 换新的 access token。
 * 并发调用共享同一个 Promise；成功后写入内存，失败抛出 ApiError（由调用方决定后续）。
 */
export function refreshSession(): Promise<string> {
  if (!refreshing) {
    refreshing = bare
      .post<ApiResponse<AccessTokenPayload>>('/auth/refresh')
      .then((res) => {
        const envelope = res.data
        const token = envelope.data?.accessToken
        if (envelope.code !== SUCCESS_CODE || !token) {
          throw new ApiError(
            envelope.code,
            envelope.message || '登录已失效，请重新登录',
            res.status,
          )
        }
        session.setAccessToken(token)
        return token
      })
      .finally(() => {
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
      } catch {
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
