import type {
  CreateDishInput,
  CreateOrgUnitInput,
  CreateStoreDishInput,
  CreateStoreInput,
  Dish,
  ListDishesQuery,
  ListStoreDishesQuery,
  OrgSubtree,
  OrgUnit,
  PageData,
  Store,
  StoreDish,
  UpdateDishInput,
  UpdateOrgUnitInput,
  UpdateStoreDishInput,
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

  // 品牌菜品库（总部维护）
  dishes: (params: Partial<ListDishesQuery>) =>
    http.get<PageData<Dish>>('/store/dishes', { params }),
  createDish: (input: CreateDishInput) => http.post<Dish>('/store/dishes', input),
  updateDish: (id: string, input: UpdateDishInput) =>
    http.patch<Dish>(`/store/dishes/${id}`, input),

  // 门店菜品
  storeDishes: (storeId: string, params: Partial<ListStoreDishesQuery>) =>
    http.get<PageData<StoreDish>>(`/store/stores/${storeId}/dishes`, { params }),
  addStoreDish: (storeId: string, input: CreateStoreDishInput) =>
    http.post<StoreDish>(`/store/stores/${storeId}/dishes`, input),
  updateStoreDish: (storeId: string, storeDishId: string, input: UpdateStoreDishInput) =>
    http.patch<StoreDish>(`/store/stores/${storeId}/dishes/${storeDishId}`, input),
}
