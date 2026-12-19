import type {
  CreateOrderInput,
  ListOrdersQuery,
  Order,
  PageData,
  PayOrderInput,
  UpdateOrderStatusInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 订单接口（契约类型来自 @restaurant/shared） */
export const orderApi = {
  create: (input: CreateOrderInput) => http.post<Order>('/orders', input),
  list: (params: Partial<ListOrdersQuery>) => http.get<PageData<Order>>('/orders', { params }),
  detail: (id: string) => http.get<Order>(`/orders/${id}`),
  updateStatus: (id: string, input: UpdateOrderStatusInput) =>
    http.patch<Order>(`/orders/${id}/status`, input),
  /** 收款走专用接口，强制记录支付方式、收款人与实收金额 */
  pay: (id: string, input: PayOrderInput) => http.post<Order>(`/orders/${id}/pay`, input),
}
