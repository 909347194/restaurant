import type { KdsTicketStatus, KdsTicketsQuery, Order } from '@restaurant/shared'
import { http } from '@/api/http'

/** KDS 工单接口：读订单快照，不 JOIN 实时主数据。 */
export const kdsApi = {
  tickets: (query: KdsTicketsQuery) => http.get<Order[]>('/kds/tickets', { params: query }),
  /** 接单 / 出餐完成：复用订单状态流转接口 */
  updateStatus: (orderId: string, status: KdsTicketStatus | 'COMPLETED') =>
    http.patch<Order>(`/orders/${orderId}/status`, { status }),
}
