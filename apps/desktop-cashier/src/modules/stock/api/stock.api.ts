/**
 * 库存台账 / 流水 / 采购 / 盘点接口（店长工作台）：
 * - 台账与流水：登录即可读（后端按数据范围过滤），storeId 由调用方锁死为本店；
 * - 采购建单/审核：stock:purchase:write；
 * - 盘点调整：stock:adjust:write（设目标数量，差额写流水，reason 必填）。
 *
 * 工厂化：默认用收银台主会话 client；店长工作台独立窗口注入 auth:bootstrap 设备凭证 client。
 */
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
} from "@restaurant/shared";
import { http, type HttpClient } from "@/api/http";

export function createStockApi(client: HttpClient = http) {
  return {
    // 采购单
    purchases: (params: Partial<ListPurchasesQuery>) =>
      client.get<PageData<PurchaseOrder>>("/stock/purchases", { params }),
    purchase: (id: string) => client.get<PurchaseOrder>(`/stock/purchases/${id}`),
    createPurchase: (input: CreatePurchaseInput) =>
      client.post<PurchaseOrder>("/stock/purchases", input),
    approvePurchase: (id: string) =>
      client.post<PurchaseOrder>(`/stock/purchases/${id}/approve`),

    // 库存台账
    inventories: (params: Partial<ListInventoryQuery>) =>
      client.get<PageData<Inventory>>("/stock/inventories", { params }),
    movements: (params: Partial<ListInventoryMovementsQuery>) =>
      client.get<PageData<InventoryMovement>>("/stock/inventory-movements", { params }),

    // 盘点调整（设目标数量，差额写流水）
    adjustInventory: (input: AdjustInventoryInput) =>
      client.post<Inventory>("/stock/inventories/adjust", input),
  };
}

export const stockApi = createStockApi();
