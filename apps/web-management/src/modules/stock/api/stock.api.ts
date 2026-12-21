import type {
  Inventory,
  InventoryCount,
  InventoryMovement,
  ListInventoryCountsQuery,
  ListInventoryMovementsQuery,
  ListInventoryQuery,
  ListPurchasesQuery,
  PageData,
  PurchaseOrder,
  ReviewInventoryCountInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/**
 * 采购入库 + 库存台账 + 盘点核对接口（契约类型来自 @restaurant/shared）。
 *
 * 端分工（2026-12-21）：门店在桌面工作台「收集」——采购建单、盘点录入；
 * 本管理端负责「核对」——采购审核入库、盘点单确认/驳回。
 * 建单/录入接口不在本端封装（后端另有来源端硬拦：web 令牌调录入接口 403）。
 */
export const stockApi = {
  // 采购单：本端只读 + 审核入库（建单在桌面工作台）
  purchases: (params: Partial<ListPurchasesQuery>) =>
    http.get<PageData<PurchaseOrder>>('/stock/purchases', { params }),
  purchase: (id: string) => http.get<PurchaseOrder>(`/stock/purchases/${id}`),
  approvePurchase: (id: string) => http.post<PurchaseOrder>(`/stock/purchases/${id}/approve`),

  // 库存台账（登录即可，按数据范围）
  inventories: (params: Partial<ListInventoryQuery>) =>
    http.get<PageData<Inventory>>('/stock/inventories', { params }),
  movements: (params: Partial<ListInventoryMovementsQuery>) =>
    http.get<PageData<InventoryMovement>>('/stock/inventory-movements', { params }),

  // 盘点单（录入在桌面工作台；本端只读 + 核对）
  counts: (params: Partial<ListInventoryCountsQuery>) =>
    http.get<PageData<InventoryCount>>('/stock/inventory-counts', { params }),
  count: (id: string) => http.get<InventoryCount>(`/stock/inventory-counts/${id}`),
  reviewCount: (id: string, input: ReviewInventoryCountInput) =>
    http.post<InventoryCount>(`/stock/inventory-counts/${id}/review`, input),
}
