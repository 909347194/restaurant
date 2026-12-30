import type {
  CreateOrderInput,
  ListOrdersQuery,
  Order,
  PageData,
  PayOrderInput,
  ReprintOrderTicketInput,
  SetServedItemsInput,
  UpdateOrderStatusInput,
  UpdateOrderItemWeightInput,
  VoidOrderItemInput,
} from "@restaurant/shared";
import { http } from "@/api/http";

/** 订单接口（契约类型来自 @restaurant/shared） */
export const orderApi = {
  create: (input: CreateOrderInput) => http.post<Order>("/orders", input),
  list: (params: Partial<ListOrdersQuery>) => http.get<PageData<Order>>("/orders", { params }),
  detail: (id: string) => http.get<Order>(`/orders/${id}`),
  updateStatus: (id: string, input: UpdateOrderStatusInput) =>
    http.patch<Order>(`/orders/${id}/status`, input),
  /** 收款走专用接口：服务端算找零、记收款人快照 */
  pay: (id: string, input: PayOrderInput) => http.post<Order>(`/orders/${id}/pay`, input),
  /**
   * 未收款订单行级退菜（划菜）：数量缺省=退整行剩余，金额由服务端按行快照折算；
   * 订单应收同步减少，全部退完自动取消订单。已收款订单请走售后退菜（orderAdjustmentApi）。
   */
  voidItem: (orderId: string, itemId: string, input: VoidOrderItemInput) =>
    http.post<Order>(`/orders/${orderId}/items/${itemId}/void`, input),
  /** 称重菜录入实际称重金额（金额必填，重量选填，不填按金额÷单价折算），仅未收款未上菜行可录 */
  updateItemWeight: (orderId: string, itemId: string, input: UpdateOrderItemWeightInput) =>
    http.patch<Order>(`/orders/${orderId}/items/${itemId}/weight`, input),
  /** 未收款订单打印预结单（对账单）：打前台小票机，不收款/不开钱箱，可重复打印 */
  precheckPrint: (orderId: string) =>
    http.post<{ taskNo: string }>(`/orders/${orderId}/precheck-print`),
  /** 外带单标记/撤销菜品已上（仅 TAKEOUT 单可用；返回最新订单详情） */
  setServedItems: (orderId: string, input: SetServedItemsInput) =>
    http.patch<Order>(`/orders/${orderId}/served-items`, input),
  /**
   * 收银台补打单据（结账单 / 后厨单）：收银写权限即可，按订单快照重发一张新打印任务，
   * 票面标注「补打」且不开钱箱（服务端校验：结账单仅已收款单、后厨单仅未取消单）。
   */
  reprintTicket: (orderId: string, input: ReprintOrderTicketInput) =>
    http.post<{ taskNo: string }>(`/orders/${orderId}/reprint-ticket`, input),
};
