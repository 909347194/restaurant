/**
 * Web 管理后台统一请求层（Axios）。
 *
 * 语义（《客户端工程规范》§3.3 / §7）：
 * - 请求拦截：注入 `Authorization: Bearer <accessToken>`；
 * - 响应拆包 `{ code, data, message }`：成功取 data；失败时 data 为空、
 *   直接把 message 统一提示给用户（reportApiError），调用方按 code 处理特殊分支；
 * - 401：用 refresh token 续期并重试原请求一次（并发 401 只发一次续期），
 *   续期失败则清会话回登录页。
 */
import axios, { AxiosError, type AxiosRequestConfig } from 'axios'
import { API_VERSION } from '@restaurant/shared'
import { reportApiError } from '@/shared/feedback/api-error'
import { session } from './session'

/** 成功业务码（与后端约定：0 为成功，其余为业务错误码） */
export const SUCCESS_CODE = 0

/** 统一响应信封 */
export interface ApiEnvelope<T> {
  code: number
  data: T | null
  message: string
}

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

/** 业务请求实例（挂拦截器） */
const client = axios.create({ baseURL: BASE_URL, timeout: 15000 })

/** 裸实例：只用于刷新令牌，绝不走拦截器，避免递归续期 */
const bare = axios.create({ baseURL: BASE_URL, timeout: 15000 })

interface RetryableConfig extends AxiosRequestConfig {
  _retried?: boolean
}

client.interceptors.request.use((config) => {
  const token = session.getAccessToken()
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`)
  }
  return config
})

let refreshing: Promise<string> | null = null

async function refreshAccessToken(): Promise<string> {
  if (!refreshing) {
    refreshing = (async () => {
      const refreshToken = session.getRefreshToken()
      if (!refreshToken) throw new ApiError(401, '登录已失效，请重新登录', 401)
      const res = await bare.post<ApiEnvelope<{ accessToken: string; refreshToken?: string }>>(
        '/auth/refresh',
        { refreshToken },
      )
      const payload = res.data
      if (payload.code !== SUCCESS_CODE || !payload.data?.accessToken) {
        throw new ApiError(payload.code, payload.message || '登录已失效，请重新登录', res.status)
      }
      session.setTokens(payload.data)
      return payload.data.accessToken
    })().finally(() => {
      refreshing = null
    })
  }
  return refreshing
}

function toApiError(err: unknown, fallbackMessage = '请求失败，请稍后重试'): ApiError {
  if (err instanceof ApiError) return err
  if (err instanceof AxiosError) {
    const status = err.response?.status ?? 0
    const body = err.response?.data as Partial<ApiEnvelope<unknown>> | undefined
    if (body && typeof body.code === 'number') {
      return new ApiError(body.code, body.message || fallbackMessage, status)
    }
    return new ApiError(status || -1, fallbackMessage, status)
  }
  return new ApiError(-1, fallbackMessage, 0)
}

/** 续期失败：清会话，回登录页（保留当前地址便于登录后回跳） */
function handleSessionExpired(): void {
  session.clear()
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    const redirect = encodeURIComponent(window.location.pathname + window.location.search)
    window.location.assign(`/login?redirect=${redirect}`)
  }
}

client.interceptors.response.use(
  (res) => {
    const envelope = res.data as ApiEnvelope<unknown>
    if (envelope && typeof envelope.code === 'number' && issetData(envelope)) {
      if (envelope.code === SUCCESS_CODE) {
        // 拆包：成功时调用方直接拿到 data
        res.data = envelope.data
        return res
      }
      const apiError = new ApiError(envelope.code, envelope.message, res.status)
      reportApiError(apiError.message)
      return Promise.reject(apiError)
    }
    return res
  },
  async (err: AxiosError) => {
    const original = err.config as RetryableConfig | undefined
    const status = err.response?.status

    // 401：续期并重试原请求一次（单飞刷新，避免并发的多个 401 各自刷新）
    if (status === 401 && original && !original._retried && session.getRefreshToken()) {
      original._retried = true
      try {
        const accessToken = await refreshAccessToken()
        original.headers = { ...(original.headers ?? {}), Authorization: `Bearer ${accessToken}` }
        return client.request(original)
      } catch {
        handleSessionExpired()
        return Promise.reject(new ApiError(401, '登录已失效，请重新登录', 401))
      }
    }

    const apiError = toApiError(err)
    if (status === 401) {
      handleSessionExpired()
    } else {
      // 业务失败：data 为空，message 统一提示给用户
      reportApiError(apiError.message)
    }
    return Promise.reject(apiError)
  },
)

function issetData(envelope: ApiEnvelope<unknown>): boolean {
  return 'data' in envelope && 'message' in envelope
}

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
