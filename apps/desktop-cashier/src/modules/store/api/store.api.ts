import type {
  AvailableGoodsQuery,
  Category,
  DiningTable,
  Goods,
  GoodsSku,
  ListGoodsQuery,
  ListStoreGoodsQuery,
  OptionGroup,
  PageData,
  Store,
  StoreConsumerSettings,
  StoreGoods,
  UpdateStoreConsumerSettingsInput,
  UpdateStoreGoodsInput,
  UpdateStoreInput,
} from "@restaurant/shared";
import { http, type HttpClient } from "@/api/http";

/**
 * 门店配置：商品/价格/桌台档案由 web 管理端维护，收银台只读消费；
 * 例外是门店级「出单时机」开关，店长/经理可在收银台设置页直接切换（字段级权限校验）。
 * 工厂化：默认用收银台主会话 client；店长工作台独立窗口注入 auth:bootstrap 设备凭证 client。
 */
export function createStoreApi(client: HttpClient = http) {
  return {
    stores: () => client.get<Store[]>("/store/stores"),
    /** 多级分类树（与 web 管理端、顾客点餐端同源） */
    categories: () => client.get<Category[]>("/store/categories"),
    /** 更新门店设置（目前收银台仅用做出单时机切换，需 pos:cashier:write 或超管） */
    updateStore: (storeId: string, input: UpdateStoreInput) =>
      client.patch<Store>(`/store/stores/${storeId}`, input),
    /** 顾客扫码点单配置（门店级，店长/经理或超管可改） */
    consumerSettings: (storeId: string) =>
      client.get<StoreConsumerSettings>(`/store/stores/${storeId}/consumer-settings`),
    updateConsumerSettings: (storeId: string, input: UpdateStoreConsumerSettingsInput) =>
      client.patch<StoreConsumerSettings>(`/store/stores/${storeId}/consumer-settings`, input),
    storeGoods: (storeId: string, params: Partial<ListStoreGoodsQuery>) =>
      client.get<PageData<StoreGoods>>(`/store/stores/${storeId}/goods`, { params }),
    availableGoods: (storeId: string, params: Partial<AvailableGoodsQuery>) =>
      client.get<PageData<Goods>>(`/store/stores/${storeId}/available-goods`, { params }),
    /** 品牌商品库（只读选品，采购建单用；写仍在 web 菜品管理） */
    goods: (params: Partial<ListGoodsQuery>) =>
      client.get<PageData<Goods>>("/store/goods", { params }),
    skus: (goodsId: string) => client.get<GoodsSku[]>(`/store/goods/${goodsId}/skus`),
    optionGroups: (goodsId: string) => client.get<OptionGroup[]>(`/store/goods/${goodsId}/option-groups`),
    /** 切店留痕：确认切换后调用，服务端从身份取操作人并校验两端门店在数据范围内 */
    recordStoreSwitch: (fromStoreId: string | null, toStoreId: string) =>
      client.post<{ recorded: boolean }>("/operation-logs/store-switch", { fromStoreId, toStoreId }),
    /** 桌台档案（前置依赖：桌台档案配置接口） */
    tables: (storeId: string) => client.get<DiningTable[]>(`/store/stores/${storeId}/tables`),
    /**
     * 沽清 / 恢复在售（卖完由店员手工置，设计口径见《业务场景与领域设计》）。
     * 仅改 status，不碰价格；后端校验数据范围与品牌资格。
     */
    updateStoreGoods: (storeId: string, storeGoodsId: string, input: UpdateStoreGoodsInput) =>
      client.patch<StoreGoods>(`/store/stores/${storeId}/goods/${storeGoodsId}`, input),
  };
}

export const storeApi = createStoreApi();
