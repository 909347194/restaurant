import type {
  AvailableGoodsQuery,
  Category,
  CreateCategoryInput,
  CreateGoodsInput,
  CreateGoodsSkuInput,
  CreateOptionGroupInput,
  CreateOptionInput,
  CreateOrgUnitInput,
  CreateDiningTableInput,
  CreateStoreGoodsInput,
  CreateStoreInput,
  DiningTable,
  Goods,
  GoodsScopesResult,
  GoodsSku,
  ListGoodsQuery,
  ListStoreGoodsQuery,
  Option,
  OptionGroup,
  OrgSubtree,
  OrgUnit,
  PageData,
  SetGoodsScopesInput,
  Store,
  StoreConsumerSettings,
  ConsumerSettingsRevision,
  StoreGoods,
  RollbackStoreConsumerSettingsInput,
  TableQr,
  UpdateGoodsInput,
  UpdateGoodsSkuInput,
  UpdateCategoryInput,
  UpdateDiningTableInput,
  UpdateOptionGroupInput,
  UpdateOptionInput,
  UpdateOrgUnitInput,
  UpdateStoreConsumerSettingsInput,
  UpdateStoreGoodsInput,
  UpdateStoreInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 组织 / 门店 / 菜品接口（契约类型来自 @restaurant/shared） */
export const storeApi = {
  // 组织树
  orgUnits: () => http.get<OrgUnit[]>('/store/org-units'),
  orgSubtree: (id: string) => http.get<OrgSubtree>(`/store/org-units/${id}/subtree`),
  createOrgUnit: (input: CreateOrgUnitInput) => http.post<OrgUnit>('/store/org-units', input),
  updateOrgUnit: (id: string, input: UpdateOrgUnitInput) =>
    http.patch<OrgUnit>(`/store/org-units/${id}`, input),

  // 门店
  stores: () => http.get<Store[]>('/store/stores'),
  createStore: (input: CreateStoreInput) => http.post<Store>('/store/stores', input),
  updateStore: (id: string, input: UpdateStoreInput) =>
    http.patch<Store>(`/store/stores/${id}`, input),

  // 顾客扫码点单配置（总部统一治理：主题/模板/品牌/公告 + 发布历史与回滚）
  consumerSettingsOverview: () =>
    http.get<StoreConsumerSettings[]>('/store/stores/consumer-settings'),
  consumerSettings: (storeId: string) =>
    http.get<StoreConsumerSettings>(`/store/stores/${storeId}/consumer-settings`),
  updateConsumerSettings: (storeId: string, input: UpdateStoreConsumerSettingsInput) =>
    http.patch<StoreConsumerSettings>(`/store/stores/${storeId}/consumer-settings`, input),
  consumerSettingsRevisions: (storeId: string) =>
    http.get<ConsumerSettingsRevision[]>(`/store/stores/${storeId}/consumer-settings/revisions`),
  rollbackConsumerSettings: (storeId: string, input: RollbackStoreConsumerSettingsInput) =>
    http.post<StoreConsumerSettings>(`/store/stores/${storeId}/consumer-settings/rollback`, input),

  // 商品分类树
  categories: () => http.get<Category[]>('/store/categories'),
  createCategory: (input: CreateCategoryInput) => http.post<Category>('/store/categories', input),
  updateCategory: (id: string, input: UpdateCategoryInput) =>
    http.patch<Category>(`/store/categories/${id}`, input),
  deleteCategory: (id: string) => http.delete(`/store/categories/${id}`),

  // 品牌商品库（总部维护）
  goods: (params: Partial<ListGoodsQuery>) =>
    http.get<PageData<Goods>>('/store/goods', { params }),
  createGoods: (input: CreateGoodsInput) => http.post<Goods>('/store/goods', input),
  updateGoods: (id: string, input: UpdateGoodsInput) =>
    http.patch<Goods>(`/store/goods/${id}`, input),

  // 菜品分发范围（总部配置）
  goodsScopes: (goodsId: string) => http.get<GoodsScopesResult>(`/store/goods/${goodsId}/scopes`),
  setGoodsScopes: (goodsId: string, input: SetGoodsScopesInput) =>
    http.put<GoodsScopesResult>(`/store/goods/${goodsId}/scopes`, input),

  // 规格 SKU（总部维护，门店下单读取）
  skus: (goodsId: string) => http.get<GoodsSku[]>(`/store/goods/${goodsId}/skus`),
  createSku: (goodsId: string, input: CreateGoodsSkuInput) =>
    http.post<GoodsSku>(`/store/goods/${goodsId}/skus`, input),
  updateSku: (id: string, input: UpdateGoodsSkuInput) => http.patch<GoodsSku>(`/store/skus/${id}`, input),
  deleteSku: (id: string) => http.delete(`/store/skus/${id}`),

  // 选项组 / 选项（总部维护，门店下单读取）
  optionGroups: (goodsId: string) => http.get<OptionGroup[]>(`/store/goods/${goodsId}/option-groups`),
  createOptionGroup: (goodsId: string, input: CreateOptionGroupInput) =>
    http.post<OptionGroup>(`/store/goods/${goodsId}/option-groups`, input),
  updateOptionGroup: (id: string, input: UpdateOptionGroupInput) =>
    http.patch<OptionGroup>(`/store/option-groups/${id}`, input),
  deleteOptionGroup: (id: string) => http.delete(`/store/option-groups/${id}`),
  createOption: (groupId: string, input: CreateOptionInput) =>
    http.post<Option>(`/store/option-groups/${groupId}/options`, input),
  updateOption: (id: string, input: UpdateOptionInput) => http.patch<Option>(`/store/options/${id}`, input),
  deleteOption: (id: string) => http.delete(`/store/options/${id}`),

  // 门店菜品
  availableGoods: (storeId: string, params: Partial<AvailableGoodsQuery>) =>
    http.get<PageData<Goods>>(`/store/stores/${storeId}/available-goods`, { params }),
  storeGoods: (storeId: string, params: Partial<ListStoreGoodsQuery>) =>
    http.get<PageData<StoreGoods>>(`/store/stores/${storeId}/goods`, { params }),
  addStoreGoods: (storeId: string, input: CreateStoreGoodsInput) =>
    http.post<StoreGoods>(`/store/stores/${storeId}/goods`, input),
  updateStoreGoods: (storeId: string, storeGoodsId: string, input: UpdateStoreGoodsInput) =>
    http.patch<StoreGoods>(`/store/stores/${storeId}/goods/${storeGoodsId}`, input),

  // 桌台档案（门店前厅配置；桌面收银台只读消费同一份档案）
  tables: (storeId: string) => http.get<DiningTable[]>(`/store/stores/${storeId}/tables`),
  createTable: (storeId: string, input: CreateDiningTableInput) =>
    http.post<DiningTable>(`/store/stores/${storeId}/tables`, input),
  updateTable: (id: string, input: UpdateDiningTableInput) =>
    http.patch<DiningTable>(`/store/tables/${id}`, input),
  /** 签发桌码：返回 HMAC 签名与扫码路径，前端渲染成二维码（D11 P3） */
  tableQr: (storeId: string, tableId: string) =>
    http.get<TableQr>(`/table-sessions/qr/${storeId}/tables/${tableId}`),
}
