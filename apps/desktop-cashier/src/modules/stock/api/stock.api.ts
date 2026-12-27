/**
 * 库存台账 / 流水 / 采购 / 盘点单接口（门店工作台：店长工作台 / 厨师长工作台）：
 * - 台账、流水、盘点单读：登录即可读（后端按数据范围过滤），storeId 由调用方锁死为本店；
 * - 采购建单（收集）：stock:purchase:write（审核入库只在 web 管理端，桌面端无此调用）；
 * - 盘点单录入（收集）：stock:adjust:write（只快照账面与实盘、不改库存；核对确认/驳回在 web 管理端）。
 *
 * 工厂化：默认用收银台主会话 client；工作台独立窗口注入 auth:bootstrap 设备凭证 client。
 */
import type {
  CreateInventoryCountInput,
  CreatePurchaseInput,
  Inventory,
  InventoryCount,
  InventoryMovement,
  ListInventoryCountsQuery,
  ListInventoryMovementsQuery,
  ListInventoryQuery,
  ListPurchasesQuery,
  PageData,
  PurchaseOrder,
  SupplierList,
} from "@restaurant/shared";
import { http, type HttpClient } from "@/api/http";

export function createStockApi(client: HttpClient = http) {
  return {
    // 采购单（建单 = 收集；核对入库在管理端）
    purchases: (params: Partial<ListPurchasesQuery>) =>
      client.get<PageData<PurchaseOrder>>("/stock/purchases", { params }),
    purchase: (id: string) => client.get<PurchaseOrder>(`/stock/purchases/${id}`),
    createPurchase: (input: CreatePurchaseInput) =>
      client.post<PurchaseOrder>("/stock/purchases", input),
    /** 供应商主数据（只读）：建单时选，名称由主数据统一，应付才能按供应商合并 */
    suppliers: () => client.get<SupplierList>("/suppliers", { params: { page: 1, pageSize: 100, status: "ACTIVE" } }),

    // 库存台账
    inventories: (params: Partial<ListInventoryQuery>) =>
      client.get<PageData<Inventory>>("/stock/inventories", { params }),
    movements: (params: Partial<ListInventoryMovementsQuery>) =>
      client.get<PageData<InventoryMovement>>("/stock/inventory-movements", { params }),

    // 盘点单（录入 = 收集；核对在管理端）
    counts: (params: Partial<ListInventoryCountsQuery>) =>
      client.get<PageData<InventoryCount>>("/stock/inventory-counts", { params }),
    count: (id: string) => client.get<InventoryCount>(`/stock/inventory-counts/${id}`),
    createCount: (input: CreateInventoryCountInput) =>
      client.post<InventoryCount>("/stock/inventory-counts", input),
  };
}

export const stockApi = createStockApi();
