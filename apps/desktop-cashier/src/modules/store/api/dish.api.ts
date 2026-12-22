/**
 * 菜品档案接口（店长工作台）：
 * - 门店层经营信息：本店读写（数据范围由后端锁本店）；
 * - 品牌层事实：只读消费 getFacts（价格/库存由业务接口提供，不在此）。
 *
 * 工厂化：默认用收银台主会话 client；店长工作台独立窗口注入 auth:bootstrap 设备凭证 client。
 */
import type {
  DishFactsView,
  StoreDishProfile,
  UpsertStoreDishProfileInput,
} from "@restaurant/shared";
import { http, type HttpClient } from "@/api/http";

export function createDishApi(client: HttpClient = http) {
  return {
    /** 门店层经营信息（本店） */
    storeProfile: (storeId: string, goodsId: string) =>
      client.get<StoreDishProfile | null>(`/dishes/stores/${storeId}/goods/${goodsId}/profile`),
    /** 批量读门店层经营信息 */
    storeProfiles: (storeId: string, goodsIds: string[]) =>
      client.get<StoreDishProfile[]>(`/dishes/stores/${storeId}/goods`, {
        params: { goodsIds: goodsIds.join(",") },
      }),
    saveStoreProfile: (storeId: string, goodsId: string, input: UpsertStoreDishProfileInput) =>
      client.put<StoreDishProfile>(`/dishes/stores/${storeId}/goods/${goodsId}/profile`, input),
    /** 品牌层已发布事实（只读；未发布返回 null） */
    brandFacts: (goodsId: string, audience: "CONSUMER" | "STAFF" = "STAFF") =>
      client.get<DishFactsView | null>(`/dishes/goods/${goodsId}/facts`, { params: { audience } }),
  };
}

export const dishApi = createDishApi();
