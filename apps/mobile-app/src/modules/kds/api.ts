import type { KdsConfig, KdsTicket } from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 门店后厨看板接口：与 Web 管理端 /desktop KDS 共用同一套只读快照接口与数据范围校验。
 * App 只读消费，不提供接单/出餐等写操作（上菜在门店现场桌台详情里做）。
 */
export const kdsApi = {
  tickets: (storeId: string) => http.get<KdsTicket[]>("/kds/tickets", { params: { storeId } }),
  config: (storeId: string) => http.get<KdsConfig>("/kds/config", { params: { storeId } }),
};

export const kdsKeys = {
  all: ["kds"] as const,
  tickets: (storeId: string) => [...kdsKeys.all, "tickets", storeId] as const,
  config: (storeId: string) => [...kdsKeys.all, "config", storeId] as const,
};
