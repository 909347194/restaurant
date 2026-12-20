import { reactive } from 'vue'

export interface ToastItem {
  id: number
  message: string
  tone: 'default' | 'success' | 'error'
}

export const toasts = reactive<ToastItem[]>([])
let seq = 0

export function toast(message: string, tone: ToastItem['tone'] = 'default'): void {
  const id = ++seq
  toasts.push({ id, message, tone })
  window.setTimeout(() => {
    const index = toasts.findIndex((t) => t.id === id)
    if (index >= 0) toasts.splice(index, 1)
  }, 2400)
}
