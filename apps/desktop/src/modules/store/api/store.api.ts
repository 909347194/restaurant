import type {
  AvailableGoodsQuery,
  DiningTable,
  Goods,
  GoodsSku,
  ListStoreGoodsQuery,
  OptionGroup,
  PageData,
  Store,
  StoreGoods,
} from "@restaurant/shared";
import { http } from "@/api/http";

/** 收银台只读消费后台配置（D1：桌台/商品/价格全部由 web 管理端维护） */
export const storeApi = {
  stores: () => http.get<Store[]>("/store/stores"),
  storeGoods: (storeId: string, params: Partial<ListStoreGoodsQuery>) =>
    http.get<PageData<StoreGoods>>(`/store/stores/${storeId}/goods`, { params }),
  availableGoods: (storeId: string, params: Partial<AvailableGoodsQuery>) =>
    http.get<PageData<Goods>>(`/store/stores/${storeId}/available-goods`, { params }),
  skus: (goodsId: string) => http.get<GoodsSku[]>(`/store/goods/${goodsId}/skus`),
  optionGroups: (goodsId: string) => http.get<OptionGroup[]>(`/store/goods/${goodsId}/option-groups`),
  /** 桌台档案（前置依赖：桌台档案配置接口） */
  tables: (storeId: string) => http.get<DiningTable[]>(`/store/stores/${storeId}/tables`),
};
