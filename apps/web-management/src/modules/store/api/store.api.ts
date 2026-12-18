import type {
  AvailableGoodsQuery,
  Category,
  CreateCategoryInput,
  CreateGoodsInput,
  CreateOrgUnitInput,
  CreateStoreGoodsInput,
  CreateStoreInput,
  Goods,
  GoodsScopesResult,
  ListGoodsQuery,
  ListStoreGoodsQuery,
  OrgSubtree,
  OrgUnit,
  PageData,
  SetGoodsScopesInput,
  Store,
  StoreGoods,
  UpdateGoodsInput,
  UpdateCategoryInput,
  UpdateOrgUnitInput,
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

  // 门店菜品
  availableGoods: (storeId: string, params: Partial<AvailableGoodsQuery>) =>
    http.get<PageData<Goods>>(`/store/stores/${storeId}/available-goods`, { params }),
  storeGoods: (storeId: string, params: Partial<ListStoreGoodsQuery>) =>
    http.get<PageData<StoreGoods>>(`/store/stores/${storeId}/goods`, { params }),
  addStoreGoods: (storeId: string, input: CreateStoreGoodsInput) =>
    http.post<StoreGoods>(`/store/stores/${storeId}/goods`, input),
  updateStoreGoods: (storeId: string, storeGoodsId: string, input: UpdateStoreGoodsInput) =>
    http.patch<StoreGoods>(`/store/stores/${storeId}/goods/${storeGoodsId}`, input),
}
