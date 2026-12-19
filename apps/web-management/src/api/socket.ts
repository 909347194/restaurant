/**
 * Socket.IO 客户端封装（KDS 实时通道）。
 * 与请求层共用 session 里的 access token；同源部署走 Nginx 转发 /socket.io。
 *
 * 设计要点：
 * - 握手带 JWT（auth.token），与后端 infra/socket 的握手鉴权对应；
 * - 自动重连；重连后重新 join-store（服务端按门店 Room 隔离）；
 * - 连接状态可被 UI 订阅；事件订阅用回调集合，避免多组件互相覆盖。
 */
import { io, type Socket } from 'socket.io-client'
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type KdsTicketEventPayload,
} from '@restaurant/shared'
import { readonly, ref, type Ref } from 'vue'
import { session } from './session'

const connected = ref(false)
const serverReady = ref(false)
let socket: Socket | null = null
/** 当前已订阅的门店（跨店账号切换用；单店账号由服务端进连自动加入） */
let activeStoreId: string | null = null

type KdsHandler = (payload: KdsTicketEventPayload) => void
const handlers = {
  newTicket: new Set<KdsHandler>(),
  ticketChanged: new Set<KdsHandler>(),
}

/** 连接状态（只读响应式，UI 可显示"实时/重连中"） */
export const socketConnected: Readonly<Ref<boolean>> = readonly(connected)

/**
 * 建立连接（幂等）。token 变化（如续期）时调用 refreshToken 更新；
 * 未登录不连接。
 */
export function connectSocket(): void {
  if (socket?.connected) return
  if (!session.accessToken.value) return

  socket = io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: { token: `Bearer ${session.accessToken.value}` },
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  })

  socket.on('connect', () => {
    connected.value = true
    serverReady.value = false
    // 重连后重新订阅之前的门店（服务端按 Room 隔离，跨店账号需显式 join）
    if (activeStoreId) {
      socket?.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: activeStoreId })
    }
  })

  socket.on(SOCKET_EVENTS.READY, () => {
    serverReady.value = true
    if (activeStoreId) {
      socket?.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: activeStoreId })
    }
  })

  socket.on(SOCKET_EVENTS.KDS_TICKET_NEW, (payload: KdsTicketEventPayload) => {
    handlers.newTicket.forEach((h) => h(payload))
  })
  socket.on(SOCKET_EVENTS.KDS_TICKET_CHANGED, (payload: KdsTicketEventPayload) => {
    handlers.ticketChanged.forEach((h) => h(payload))
  })

  socket.on('disconnect', () => {
    connected.value = false
    serverReady.value = false
  })
  socket.on('connect_error', () => {
    connected.value = false
    serverReady.value = false
  })
}

/** 令牌续期后更新握手凭证（下次重连生效） */
export function refreshSocketToken(): void {
  if (socket) {
    socket.auth = { token: `Bearer ${session.accessToken.value ?? ''}` }
  }
}

/** 订阅某门店的实时事件（跨店账号切换门店时调用；单店账号传本店 ID 亦可） */
export function subscribeStore(storeId: string): void {
  activeStoreId = storeId
  if (socket?.connected) {
    socket.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId })
  }
}

/** 注册 KDS 事件处理器，返回取消订阅函数 */
export function onKdsTicket(events: {
  onNew?: KdsHandler
  onChange?: KdsHandler
}): () => void {
  if (events.onNew) handlers.newTicket.add(events.onNew)
  if (events.onChange) handlers.ticketChanged.add(events.onChange)
  return () => {
    if (events.onNew) handlers.newTicket.delete(events.onNew)
    if (events.onChange) handlers.ticketChanged.delete(events.onChange)
  }
}

/** 断开并清理（登出 / 组件卸载时按需调用） */
export function disconnectSocket(): void {
  socket?.removeAllListeners()
  socket?.disconnect()
  socket = null
  activeStoreId = null
  connected.value = false
  serverReady.value = false
}
