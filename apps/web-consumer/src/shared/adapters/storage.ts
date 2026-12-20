import type { StorageAdapter } from '@restaurant/consumer-core'

export const storageAdapter: StorageAdapter = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // 隐私模式/存储满时忽略，游客令牌仅本次内存可用
    }
  },
  removeItem(key) {
    try {
      window.localStorage.removeItem(key)
    } catch {
      // ignore
    }
  },
}
