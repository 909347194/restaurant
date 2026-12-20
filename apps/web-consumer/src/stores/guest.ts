import { defineStore } from 'pinia'
import { ref } from 'vue'
import { isCredentialExpired } from '@restaurant/consumer-core'
import { storageAdapter } from '@/shared/adapters/storage'

export interface GuestCredential {
  token: string
  guestId: string
  storeId: string
  expiresAt: string
}

const KEY_PREFIX = 'consumer_guest:'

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

  function resetRuntime(): void {
    sessionId.value = null
    token.value = null
    guestId.value = null
    storeId.value = null
    expiresAt.value = null
  }

  function hydrate(id: string): boolean {
    if (sessionId.value === id && token.value) {
      if (!isCredentialExpired(expiresAt.value)) return true
      storageAdapter.removeItem(key(id))
      resetRuntime()
      return false
    }
    const raw = storageAdapter.getItem(key(id))
    if (!raw) {
      // 切换到无凭证的桌会话时，清掉上一桌的内存令牌，避免串桌请求
      if (sessionId.value && sessionId.value !== id) resetRuntime()
      return false
    }
    try {
      const parsed = JSON.parse(raw) as GuestCredential
      if (!parsed.token || !parsed.expiresAt || !parsed.storeId) {
        storageAdapter.removeItem(key(id))
        if (sessionId.value === id) resetRuntime()
        return false
      }
      if (isCredentialExpired(parsed.expiresAt)) {
        storageAdapter.removeItem(key(id))
        resetRuntime()
        return false
      }
      sessionId.value = id
      token.value = parsed.token
      guestId.value = parsed.guestId
      storeId.value = parsed.storeId
      expiresAt.value = parsed.expiresAt
      return true
    } catch {
      storageAdapter.removeItem(key(id))
      if (sessionId.value === id) resetRuntime()
      return false
    }
  }

  function setCredential(id: string, credential: GuestCredential): void {
    sessionId.value = id
    token.value = credential.token
    guestId.value = credential.guestId
    storeId.value = credential.storeId
    expiresAt.value = credential.expiresAt
    storageAdapter.setItem(key(id), JSON.stringify(credential))
  }

  function clearCurrent(): void {
    if (sessionId.value) storageAdapter.removeItem(key(sessionId.value))
    resetRuntime()
  }

  return { sessionId, token, guestId, storeId, expiresAt, hydrate, setCredential, clearCurrent }
})
