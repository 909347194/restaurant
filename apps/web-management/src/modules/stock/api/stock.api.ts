import type {
  AdjustInventoryInput,
  CreatePurchaseInput,
  Inventory,
  InventoryMovement,
  ListInventoryMovementsQuery,
  ListInventoryQuery,
  ListPurchasesQuery,
  PageData,
  PurchaseOrder,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 采购入库 + 库存台账接口（契约类型来自 @restaurant/shared）。 */
export const stockApi = {
  // 采购单（超管 + 门店管理层；读另含财务）
  purchases: (params: Partial<ListPurchasesQuery>) =>
    http.get<PageData<PurchaseOrder>>('/stock/purchases', { params }),
  purchase: (id: string) => http.get<PurchaseOrder>(`/stock/purchases/${id}`),
  createPurchase: (input: CreatePurchaseInput) => http.post<PurchaseOrder>('/stock/purchases', input),
  approvePurchase: (id: string) => http.post<PurchaseOrder>(`/stock/purchases/${id}/approve`),

  // 库存台账（登录即可，按数据范围）
  inventories: (params: Partial<ListInventoryQuery>) =>
    http.get<PageData<Inventory>>('/stock/inventories', { params }),
  movements: (params: Partial<ListInventoryMovementsQuery>) =>
    http.get<PageData<InventoryMovement>>('/stock/inventory-movements', { params }),
  /** B3：盘点调整（设目标数量，差额写流水） */
  adjustInventory: (input: AdjustInventoryInput) =>
    http.post<Inventory>('/stock/inventories/adjust', input),
}
