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

    let firstConnect = true
    const report = (status: RealtimeStatus) => handlers.onStatus?.(status)

    socket.on('connect', () => {
      const status: RealtimeStatus = firstConnect ? 'connected' : 'connected'
      firstConnect = false
      report(status)
    })
    socket.on('disconnect', () => report('disconnected'))
    socket.io.on('reconnect_attempt', () => report('reconnecting'))
    socket.on('connect_error', () => report('reconnecting'))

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
