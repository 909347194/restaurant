/**
 * 统一错误提示出口（与 web-management 同约定）：
 * 请求层所有业务错误最终都经 reportApiError 走同一个入口 → 全局 Sonner toast。
 */
type ApiErrorListener = (message: string) => void;

const listeners = new Set<ApiErrorListener>();

export function onApiError(listener: ApiErrorListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportApiError(message: string): void {
  if (listeners.size > 0) {
    for (const fn of listeners) fn(message);
    return;
  }
  console.warn("[api-error]", message);
}
