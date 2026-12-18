/**
 * 统一错误提示出口（占位）：
 * 请求层的所有业务错误最终都经 `reportApiError` 走同一个入口，
 * 后续接入 shadcn-vue 的 Toast/Sonner 时只改这里，不动业务代码。
 */
type ApiErrorListener = (message: string) => void

const listeners = new Set<ApiErrorListener>()

export function onApiError(listener: ApiErrorListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function reportApiError(message: string): void {
  if (listeners.size > 0) {
    for (const fn of listeners) fn(message)
    return
  }
  // 骨架阶段兜底：Toast 未挂载时打到控制台，便于开发期发现错误
  console.warn('[api-error]', message)
}
