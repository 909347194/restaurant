import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import {
  createGuestChatController,
  type GuestChatController,
  type GuestChatSnapshot,
} from '@restaurant/consumer-core'
import { consumerApi } from '@/shared/api'
import { storageAdapter } from '@/shared/adapters/storage'

/**
 * 顾客桌台聊天（H5 壳层）：
 * - 业务状态机全部在 @restaurant/consumer-core 的 createGuestChatController（与小程序共用）；
 * - 这里只做两件事：按 sessionId 持有控制器、把快照桥接成 Vue 响应式（未读角标等由快照派生）。
 */
const EMPTY_SNAPSHOT: GuestChatSnapshot = {
  phase: 'idle',
  enabled: null,
  state: null,
  bubbles: [],
  hasMore: false,
  loadingOlder: false,
  closed: false,
  error: null,
  lastSeenAt: null,
  unreadCount: 0,
  online: true,
  queuedCount: 0,
}

let networkBound = false

/** 全局只注册一次网络监听：上报给所有聊天控制器；恢复联网时自动补发 outbox 并补拉漏掉的回复 */
function bindNetworkMonitor(list: Map<string, GuestChatController>): void {
  if (networkBound || typeof window === 'undefined') return
  networkBound = true
  const apply = (isOnline: boolean): void => {
    for (const controller of list.values()) {
      void controller.setOnline(isOnline)
      // 不等补发完成：补发可能正在等网络超时，但漏掉的员工回复要尽快补拉
      if (isOnline) {
        const snap = controller.getSnapshot()
        if (snap.phase === 'ready' && !snap.closed) void controller.refreshState()
      }
    }
  }
  window.addEventListener('online', () => apply(true))
  window.addEventListener('offline', () => apply(false))
}

export const useGuestChatStore = defineStore('guest-chat', () => {
  const controllers = new Map<string, GuestChatController>()
  const snapshots = shallowRef<Record<string, GuestChatSnapshot>>({})

  function writeSnapshot(sessionId: string, snapshot: GuestChatSnapshot): void {
    snapshots.value = { ...snapshots.value, [sessionId]: snapshot }
  }

  /** 取（或创建）某桌的聊天控制器；token 每发请求时现取，令牌刷新不用重建 */
  function ensure(sessionId: string, getToken: () => string | null): GuestChatController {
    const existing = controllers.get(sessionId)
    if (existing) return existing
    const controller = createGuestChatController({
      api: consumerApi,
      storage: storageAdapter,
      getToken,
      sessionId,
      releaseMedia: (src) => {
        if (src.startsWith('blob:')) URL.revokeObjectURL(src)
      },
    })
    controller.subscribe(() => writeSnapshot(sessionId, controller.getSnapshot()))
    controllers.set(sessionId, controller)
    writeSnapshot(sessionId, controller.getSnapshot())
    bindNetworkMonitor(controllers)
    if (typeof navigator !== 'undefined') {
      void controller.setOnline(navigator.onLine !== false)
    }
    return controller
  }

  /** 登记外部创建的控制器（门店咨询页复用同一套聊天状态机与气泡/图片缓存） */
  function registerController(sessionId: string, controller: GuestChatController): void {
    controllers.set(sessionId, controller)
    controller.subscribe(() => writeSnapshot(sessionId, controller.getSnapshot()))
    writeSnapshot(sessionId, controller.getSnapshot())
    bindNetworkMonitor(controllers)
  }

  function getController(sessionId: string): GuestChatController | undefined {
    return controllers.get(sessionId)
  }

  function snapshot(sessionId: string): GuestChatSnapshot {
    return snapshots.value[sessionId] ?? EMPTY_SNAPSHOT
  }

  function dispose(sessionId: string): void {
    controllers.get(sessionId)?.dispose()
    controllers.delete(sessionId)
    if (snapshots.value[sessionId]) {
      const next = { ...snapshots.value }
      delete next[sessionId]
      snapshots.value = next
    }
  }

  /** 服务入口按钮的未读角标：能力未开通或已结束时不显示 */
  function badgeCount(sessionId: string): number {
    const snap = snapshot(sessionId)
    if (snap.enabled === false || snap.closed) return 0
    return snap.unreadCount
  }

  return {
    ensure,
    registerController,
    getController,
    snapshot,
    dispose,
    badgeCount,
  }
})