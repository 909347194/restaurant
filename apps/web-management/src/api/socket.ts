/**
 * Socket.IO 客户端封装（KDS 实时通道）。
 * 与请求层共用 session 里的 access token；同源部署走 Nginx / Vite 转发 /socket.io。
 *
 * 设计要点：
 * - 握手带 JWT（auth.token），与后端 infra/socket 的握手鉴权对应；
 * - 实例与「握手凭证」绑定：同一凭证复用同一实例；凭证变化（换账号）先销毁旧实例再重建，
 *   绝不沿用上一个登录人的连接；
 * - 握手被拒（UNAUTHORIZED，access token 过期/被吊销）：用 refresh Cookie 续期一次，带新 token 重连；
 *   续期明确失效则停止重连（避免带着死凭证无限重连刷日志），等重新登录后重建；
 * - 自动重连；重连后服务端重新 READY，由 READY 处理器统一重新 join-store（按门店 Room 隔离）；
 * - 连接状态可被 UI 订阅；事件订阅用回调集合，避免多组件互相覆盖。
 */
import { io, type Socket } from 'socket.io-client'
import {
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type KdsConfigEventPayload,
  type KdsTicketEventPayload,
} from '@restaurant/shared'
import { readonly, ref, type Ref } from 'vue'
import { isTransientError, onAccessTokenRefreshed, refreshSession } from './http'
import { session } from './session'

const connected = ref(false)
const serverReady = ref(false)
let socket: Socket | null = null
/** 当前实例握手时使用的 Bearer 凭证（识别「同凭证复用」还是「换凭证重建」） */
let handshakeToken: string | null = null
/** 单飞标记：同一时刻只允许一个握手被拒后的续期恢复流程 */
let recoveringUnauthorized = false
/** 当前已订阅的门店（跨店账号切换用；单店账号由服务端进连自动加入） */
let activeStoreId: string | null = null

type KdsHandler = (payload: KdsTicketEventPayload) => void
type KdsConfigHandler = (payload: KdsConfigEventPayload) => void
const handlers = {
  newTicket: new Set<KdsHandler>(),
  ticketChanged: new Set<KdsHandler>(),
  configChanged: new Set<KdsConfigHandler>(),
}

/** 连接状态（只读响应式，UI 可显示"实时/重连中"） */
export const socketConnected: Readonly<Ref<boolean>> = readonly(connected)

function currentBearer(): string | null {
  const token = session.accessToken.value
  return token ? `Bearer ${token}` : null
}

/** 后端握手鉴权失败统一以 `UNAUTHORIZED: ...` 作为 Error message 下发 */
function isUnauthorizedError(err: unknown): boolean {
  const message = (err as { message?: unknown } | null)?.message
  return typeof message === 'string' && message.startsWith('UNAUTHORIZED')
}

/** 彻底销毁当前实例（不触碰 UI 事件订阅集合与 activeStoreId，由调用方决定是否复位） */
function destroySocketInstance(): void {
  if (!socket) return
  socket.removeAllListeners()
  socket.disconnect()
  socket = null
  handshakeToken = null
  connected.value = false
  serverReady.value = false
}

/**
 * 建立连接（幂等）。
 * - 未登录不连接；
 * - 同一凭证已有实例（连接中 / 已连接 / 自动重连中）→ 直接复用；
 * - 凭证已变（换了账号）→ 销毁旧实例后按新凭证重建。
 */
export function connectSocket(): void {
  const bearer = currentBearer()
  if (!bearer) return
  if (socket && handshakeToken === bearer) return
  destroySocketInstance()

  handshakeToken = bearer
  const instance = io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: { token: bearer },
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  })
  socket = instance

  instance.on('connect', () => {
    connected.value = true
    serverReady.value = false
    // 不在这里 join：服务端鉴权与初始 Room 在 READY 时完成，JOIN_STORE 只在 READY 后发一次。
    // 重连同理——服务端会再次 READY，由 READY 处理器统一重新订阅，避免重复订阅。
  })

  instance.on(SOCKET_EVENTS.READY, () => {
    serverReady.value = true
    // 唯一 join 入口：服务端已鉴权并完成初始 Room，此时显式加入目标门店 Room。
    if (activeStoreId) {
      instance.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: activeStoreId })
    }
  })

  instance.on(SOCKET_EVENTS.KDS_TICKET_NEW, (payload: KdsTicketEventPayload) => {
    handlers.newTicket.forEach((h) => h(payload))
  })
  instance.on(SOCKET_EVENTS.KDS_TICKET_CHANGED, (payload: KdsTicketEventPayload) => {
    handlers.ticketChanged.forEach((h) => h(payload))
  })
  instance.on(SOCKET_EVENTS.KDS_CONFIG_CHANGED, (payload: KdsConfigEventPayload) => {
    handlers.configChanged.forEach((h) => h(payload))
  })

  instance.on('disconnect', () => {
    connected.value = false
    serverReady.value = false
  })
  instance.on('connect_error', (err: Error) => {
    connected.value = false
    serverReady.value = false
    if (isUnauthorizedError(err)) {
      void recoverFromUnauthorized()
    }
  })
}

/**
 * 握手被拒（access token 过期/被吊销）时的自愈：
 * 调请求层单飞续期 → 成功后由 onAccessTokenRefreshed 钩子刷新握手凭证并重连；
 * 续期明确失效（非瞬时错误）→ 停掉重连，避免无限 44 重连，等重新登录后由 connectSocket 重建。
 */
async function recoverFromUnauthorized(): Promise<void> {
  if (recoveringUnauthorized || !socket) return
  recoveringUnauthorized = true
  const target = socket
  try {
    await refreshSession()
  } catch (err) {
    if (!isTransientError(err) && socket === target) {
      destroySocketInstance()
    }
  } finally {
    recoveringUnauthorized = false
  }
}

/**
 * 令牌续期后同步握手凭证：
 * - 连接尚在（已连接）：只更新 auth，供下次（自动）重连使用，不打断当前连接；
 * - 正处在重连/握手中且凭证已变化：断开后立即用新凭证重新握手。
 */
export function refreshSocketToken(): void {
  if (!socket) return
  const bearer = currentBearer()
  if (!bearer) return
  socket.auth = { token: bearer }
  if (handshakeToken === bearer) return
  handshakeToken = bearer
  if (!socket.connected) {
    socket.disconnect()
    socket.connect()
  }
}

/** 订阅某门店的实时事件（跨店账号切换门店时调用；单店账号传本店 ID 亦可） */
export function subscribeStore(storeId: string): void {
  activeStoreId = storeId
  // 只在服务端 READY 后才 join；若在握手完成前调用，交给 READY 处理器补订阅。
  if (serverReady.value && socket?.connected) {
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

/** 注册大屏配置变更处理器（收到后重取 GET /kds/config） */
export function onKdsConfigChanged(handler: KdsConfigHandler): () => void {
  handlers.configChanged.add(handler)
  return () => {
    handlers.configChanged.delete(handler)
  }
}

/** 断开并清理（登出时调用：连接、凭证、门店订阅全部复位） */
export function disconnectSocket(): void {
  destroySocketInstance()
  activeStoreId = null
  recoveringUnauthorized = false
}

// 请求层续期成功（含普通接口 401 触发的续期）→ 同步 socket 握手凭证
onAccessTokenRefreshed(() => {
  refreshSocketToken()
})