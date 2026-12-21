import { defineStore } from 'pinia'
import { ref } from 'vue'
import { isCredentialExpired } from '@restaurant/consumer-core'
import { storageAdapter } from '@/shared/adapters/storage'

export interface GuestCredential {
  token: string
  guestId: string
  storeId: string
  expiresAt: string
  /**
   * 代客点单（App 选桌 → `/entry` 换票进入）标记：只有员工换票签发的凭证带它。
   * 顾客自助扫码 / 小程序扫码进来的凭证没有这个字段（或为 false）。
   * 仅用于收敛顾客专属动作：不显示「呼叫服务员」「重新扫码」，把「请重新扫码」改成「回选桌页」。
   */
  staff?: boolean
}

const KEY_PREFIX = 'consumer_guest:'
const CURRENT_SESSION_KEY = 'consumer_current_session'

function key(sessionId: string): string {
  return `${KEY_PREFIX}${sessionId}`
}

/** 当前桌会话游客凭证（localStorage 持久化，刷新/重进免重复扫码） */
export const useGuestStore = defineStore('guest', () => {
  const sessionId = ref<string | null>(null)
  const token = ref<string | null>(null)
  const guestId = ref<string | null>(null)
  const storeId = ref<string | null>(null)
  const expiresAt = ref<string | null>(null)
  /** 当前凭证是否来自员工代客点单换票（见 GuestCredential.staff） */
  const staff = ref(false)

  function resetRuntime(): void {
    sessionId.value = null
    token.value = null
    guestId.value = null
    storeId.value = null
    expiresAt.value = null
    staff.value = false
  }

  function hydrate(id: string): boolean {
    if (sessionId.value === id && token.value) {
      if (!isCredentialExpired(expiresAt.value)) {
        storageAdapter.setItem(CURRENT_SESSION_KEY, id)
        return true
      }
      storageAdapter.removeItem(key(id))
      if (storageAdapter.getItem(CURRENT_SESSION_KEY) === id) {
        storageAdapter.removeItem(CURRENT_SESSION_KEY)
      }
      resetRuntime()
      return false
    }
    const raw = storageAdapter.getItem(key(id))
    if (!raw) {
      // 切换到无凭证的桌会话时，清掉上一桌的内存令牌，避免串桌请求
      if (sessionId.value && sessionId.value !== id) resetRuntime()
      if (storageAdapter.getItem(CURRENT_SESSION_KEY) === id) {
        storageAdapter.removeItem(CURRENT_SESSION_KEY)
      }
      return false
    }
    try {
      const parsed = JSON.parse(raw) as GuestCredential
      if (!parsed.token || !parsed.expiresAt || !parsed.storeId) {
        storageAdapter.removeItem(key(id))
        if (storageAdapter.getItem(CURRENT_SESSION_KEY) === id) {
          storageAdapter.removeItem(CURRENT_SESSION_KEY)
        }
        if (sessionId.value === id) resetRuntime()
        return false
      }
      if (isCredentialExpired(parsed.expiresAt)) {
        storageAdapter.removeItem(key(id))
        if (storageAdapter.getItem(CURRENT_SESSION_KEY) === id) {
          storageAdapter.removeItem(CURRENT_SESSION_KEY)
        }
        resetRuntime()
        return false
      }
      sessionId.value = id
      token.value = parsed.token
      guestId.value = parsed.guestId
      storeId.value = parsed.storeId
      expiresAt.value = parsed.expiresAt
      staff.value = parsed.staff === true
      storageAdapter.setItem(CURRENT_SESSION_KEY, id)
      return true
    } catch {
      storageAdapter.removeItem(key(id))
      if (storageAdapter.getItem(CURRENT_SESSION_KEY) === id) {
        storageAdapter.removeItem(CURRENT_SESSION_KEY)
      }
      if (sessionId.value === id) resetRuntime()
      return false
    }
  }

  /** 刷新/重开首页时恢复最近一次有效桌会话（与小程序 hydrateCurrent 对齐） */
  function hydrateCurrent(): boolean {
    const id = storageAdapter.getItem(CURRENT_SESSION_KEY)
    if (!id) return false
    if (hydrate(id)) return true
    storageAdapter.removeItem(CURRENT_SESSION_KEY)
    return false
  }

  function setCredential(id: string, credential: GuestCredential): void {
    sessionId.value = id
    token.value = credential.token
    guestId.value = credential.guestId
    storeId.value = credential.storeId
    expiresAt.value = credential.expiresAt
    staff.value = credential.staff === true
    storageAdapter.setItem(key(id), JSON.stringify(credential))
    storageAdapter.setItem(CURRENT_SESSION_KEY, id)
  }

  function clearCurrent(): void {
    if (sessionId.value) {
      storageAdapter.removeItem(key(sessionId.value))
      if (storageAdapter.getItem(CURRENT_SESSION_KEY) === sessionId.value) {
        storageAdapter.removeItem(CURRENT_SESSION_KEY)
      }
    }
    resetRuntime()
  }

  return {
    sessionId,
    token,
    guestId,
    storeId,
    expiresAt,
    staff,
    hydrate,
    hydrateCurrent,
    setCredential,
    clearCurrent,
  }
})
