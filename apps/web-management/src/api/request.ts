/**
 * 统一请求层：全链路响应结构 `{ code, data, message }`。
 *
 * 拆包语义（与后端工程规范对齐）：
 * - 成功：code 为成功码，data 有值、message 为空 —— 本层直接返回 data；
 * - 失败：data 为空，message 承载可读错误 —— 本层抛 ApiError，把 message
 *   原样带给调用方直接提示用户（不设 details，不二次拼装）。
 */

const API_PREFIX = '/api'

export class ApiError extends Error {
  /** 业务错误码（与 HTTP 状态码分离） */
  readonly code: number
  /** HTTP 状态码 */
  readonly status: number

  constructor(code: number, message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

interface ApiResponseEnvelope {
  code: number
  data: unknown
  message: string
}

/** 成功业务码。0 表示成功，其余为业务错误码（如 40001 参数校验失败）。 */
export const SUCCESS_CODE = 0

function buildUrl(path: string): string {
  return path.startsWith('/') ? `${API_PREFIX}${path}` : `${API_PREFIX}/${path}`
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(buildUrl(path), {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'include',
  })

  let envelope: ApiResponseEnvelope | null = null
  try {
    envelope = (await res.json()) as ApiResponseEnvelope
  } catch {
    // 响应体不是 JSON（网关错误/HTML 错误页），降级为 HTTP 状态信息
    throw new ApiError(res.status, `请求失败（HTTP ${res.status}）`, res.status)
  }

  if (envelope.code === SUCCESS_CODE && res.ok) {
    return envelope.data as T
  }
  // 失败：data 为空、message 承载可读错误，直接把 message 交给上层提示用户
  throw new ApiError(envelope.code, envelope.message || `请求失败（HTTP ${res.status}）`, res.status)
}

export const http = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
}
