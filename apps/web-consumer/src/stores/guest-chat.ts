import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import {
  createGuestChatController,
  guestChatPreview,
  latestStaffReply,
  type GuestChatController,
  type GuestChatSnapshot,
} from '@restaurant/consumer-core'
import { consumerApi } from '@/shared/api'
import { storageAdapter } from '@/shared/adapters/storage'

/**
 * 顾客桌台聊天（H5 壳层）：
 * - 业务状态机全部在 @restaurant/consumer-core 的 createGuestChatController（与小程序共用）；
 * - 这里只做三件事：按 sessionId 持有控制器、把快照桥接成 Vue 响应式、呼叫服务员的 30 秒冷却（跨面板/聊天页共享）。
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
}

const CALL_STORAGE_PREFIX = 'consumer_service_call:'
/** 与服务端 30 秒去重对齐：成功呼叫后本机也进入冷却，避免连点 */
export const SERVICE_CALL_COOLDOWN_MS = 30_000

function readStoredCallAt(sessionId: string): number {
  try {
    const raw = window.sessionStorage.getItem(CALL_STORAGE_PREFIX + sessionId)
    const n = raw ? Number(raw) : 0
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

export const useGuestChatStore = defineStore('guest-chat', () => {
  const controllers = new Map<string, GuestChatController>()
  const snapshots = shallowRef<Record<string, GuestChatSnapshot>>({})
  /** 呼叫成功的时间戳（ms），按 sessionId；0 = 未呼叫 */
  const calledAt = shallowRef<Record<string, number>>({})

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
    writeSnapshot(sessionId, controller.getSnapshot())
    controllers.set(sessionId, controller)
    return controller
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

  /** 服务面板「发消息给门店」副标题：最新一条员工回复摘要 */
  function latestReplyText(sessionId: string): string {
    const reply = latestStaffReply(snapshot(sessionId).bubbles)
    return reply ? guestChatPreview(reply) : ''
  }

  function calledAtFor(sessionId: string): number {
    const known = calledAt.value[sessionId]
    if (known !== undefined) return known
    const stored = readStoredCallAt(sessionId)
    calledAt.value = { ...calledAt.value, [sessionId]: stored }
    return stored
  }

  function markServiceCalled(sessionId: string, at: number = Date.now()): void {
    calledAt.value = { ...calledAt.value, [sessionId]: at }
    try {
      window.sessionStorage.setItem(CALL_STORAGE_PREFIX + sessionId, String(at))
    } catch {
      // 隐私模式忽略
    }
  }

  return {
    ensure,
    getController,
    snapshot,
    dispose,
    badgeCount,
    latestReplyText,
    calledAtFor,
    markServiceCalled,
  }
})