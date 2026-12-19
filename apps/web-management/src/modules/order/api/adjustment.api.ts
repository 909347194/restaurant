import type {
  CreateOrderAdjustmentInput,
  ListOrderAdjustmentsQuery,
  OrderAdjustment,
  PageData,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 订单售后调整接口：财务/超管可查询与登记。 */
export const adjustmentApi = {
  list: (params: Partial<ListOrderAdjustmentsQuery>) =>
    http.get<PageData<OrderAdjustment>>('/order-adjustments', { params }),
  create: (input: CreateOrderAdjustmentInput) =>
    http.post<OrderAdjustment>('/order-adjustments', input),
}
