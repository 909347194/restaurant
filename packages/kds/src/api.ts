/**
 * KDS API service：两端共用的同一套接口调用（只读拉工单快照 + 大屏展示配置）。
 * HttpAdapter 负责注入身份凭证（管理端登录 token / 第二屏设备 token）与统一拆包错误映射。
 * 状态流转不属于 KDS：接单/出餐在门店前台终端完成，本包不提供任何写接口。
 */
import type { KdsConfig, KdsTicket, KdsTicketsQuery } from "@restaurant/shared";
import type { HttpAdapter } from "./adapters.js";

export const KDS_API_PREFIX = "/kds";

export interface KdsApi {
  /** 拉工单队列（storeId 由调用方给：管理端来自下拉/链接参数，第二屏来自设备身份） */
  tickets(query: KdsTicketsQuery): Promise<KdsTicket[]>;
  /** 读大屏展示配置（门店级：自动轮换 / 每桌秒数 / 轮换顺序 / 是否显示等待时长） */
  config(query: { storeId: string }): Promise<KdsConfig>;
}

export function createKdsApi(http: HttpAdapter): KdsApi {
  return {
    tickets(query) {
      const params: Record<string, string | string[]> = { storeId: query.storeId };
      if (query.status?.length) params.status = [...query.status];
      return http.get<KdsTicket[]>(`${KDS_API_PREFIX}/tickets`, params);
    },
    config(query) {
      return http.get<KdsConfig>(`${KDS_API_PREFIX}/config`, { storeId: query.storeId });
    },
  };
}
