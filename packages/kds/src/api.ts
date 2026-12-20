/**
 * KDS API service：两端共用的同一套接口调用（读工单快照 / 接单出餐流转）。
 * HttpAdapter 负责注入身份凭证（管理端登录 token / 第二屏设备 token）与统一拆包错误映射。
 */
import type { KdsTicketStatus, KdsTicketsQuery, Order } from "@restaurant/shared";
import type { HttpAdapter } from "./adapters.js";

export const KDS_API_PREFIX = "/kds";

export interface KdsApi {
  /** 拉工单队列（storeId 由调用方给：管理端来自下拉/链接参数，第二屏来自设备身份） */
  tickets(query: KdsTicketsQuery): Promise<Order[]>;
  /** 接单 / 出餐完成：复用订单状态流转接口 */
  updateStatus(orderId: string, status: KdsTicketStatus | "COMPLETED"): Promise<Order>;
}

export function createKdsApi(http: HttpAdapter): KdsApi {
  return {
    tickets(query) {
      const params: Record<string, string | string[]> = { storeId: query.storeId };
      if (query.status?.length) params.status = [...query.status];
      return http.get<Order[]>(`${KDS_API_PREFIX}/tickets`, params);
    },
    updateStatus(orderId, status) {
      return http.patch<Order>(`/orders/${encodeURIComponent(orderId)}/status`, { status });
    },
  };
}
