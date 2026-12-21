import type {
  CreateOrderAdjustmentInput,
  ListOrderAdjustmentsQuery,
  OrderAdjustment,
  PageData,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 订单售后调整接口：2026-12-21 收口为超管可查询与登记（财务只读报表，不进售后通道）。 */
export const adjustmentApi = {
  list: (params: Partial<ListOrderAdjustmentsQuery>) =>
    http.get<PageData<OrderAdjustment>>('/order-adjustments', { params }),
  create: (input: CreateOrderAdjustmentInput) =>
    http.post<OrderAdjustment>('/order-adjustments', input),
}
