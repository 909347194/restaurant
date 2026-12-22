import { io } from 'socket.io-client'
import { SOCKET_EVENTS } from '@restaurant/shared/constants'
import type { RealtimeAdapter, RealtimeConnection, RealtimeStatus } from '@restaurant/consumer-core'

const CONSUMER_EVENTS = [
  SOCKET_EVENTS.READY,
  SOCKET_EVENTS.CONSUMER_CART_UPDATED,
  SOCKET_EVENTS.CONSUMER_SESSION_UPDATED,
  SOCKET_EVENTS.CONSUMER_ORDER_UPDATED,
  SOCKET_EVENTS.CONSUMER_MENU_CHANGED,
  SOCKET_EVENTS.CONSUMER_STORE_UPDATED,
  // 顾客桌台聊天：新消息 / 会话关闭（白名单缺了会被静默丢弃）
  SOCKET_EVENTS.CONSUMER_CHAT_MESSAGE,
  SOCKET_EVENTS.CONSUMER_CHAT_CLOSED,
] as const

/** Socket.IO 适配器：游客令牌走 handshake.auth.token，与服务端 verifyGuestToken 对齐 */
export const socketAdapter: RealtimeAdapter = {
  connect(token, handlers): RealtimeConnection {
    const socket = io({
      path: '/socket.io',
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5000,
    })

    let stoppedByAuth = false
    const report = (status: RealtimeStatus) => handlers.onStatus?.(status)

    socket.on('connect', () => {
      stoppedByAuth = false
      report('connected')
    })
    socket.on('disconnect', (reason) => {
      report('disconnected')
      // 服务端主动断开（io server disconnect）socket.io 不会自动重连；除非是鉴权失败主动停止
      if (reason === 'io server disconnect' && !stoppedByAuth) {
        report('reconnecting')
        socket.connect()
      }
    })
    socket.io.on('reconnect_attempt', () => report('reconnecting'))
    socket.on('connect_error', (err: Error) => {
      // 令牌无效/过期时停止重连，等待账号/游客令牌刷新或 HTTP 401 清理凭据
      if (/UNAUTHORIZED/i.test(err?.message ?? '')) {
        stoppedByAuth = true
        socket.disconnect()
        report('disconnected')
        return
      }
      report('reconnecting')
    })

    for (const event of CONSUMER_EVENTS) {
      socket.on(event, (payload: unknown) => handlers.onEvent(event, payload))
    }

    return {
      disconnect() {
        socket.removeAllListeners()
        socket.disconnect()
      },
    }
  },
}
