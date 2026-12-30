import type {
  Category,
  CreateOrderInput,
  CreateTableSessionInput,
  DiningTable,
  GoodsSku,
  ListTableSessionsQuery,
  OptionGroup,
  Order,
  ORDER_DINE_TYPES,
  OrderStatus,
  PageData,
  PayOrderInput,
  SetKitchenHoldInput,
  SetServedItemsInput,
  UpdateOrderItemWeightInput,
  StoreGoods,
  TableSession,
  TableSessionEntryTicket,
} from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 店内作业（POS）接口：与 apps/desktop-cashier 的调用一一对应。
 *
 * 为什么先手抄一遍而不是直接复用：desktop 的封装依赖它的 http 实例（主进程令牌、
 * Cookie 走 Electron 会话），App 端注入不了。长期方案是填上 packages/api-client
 * 作为「一个契约、多个壳」，在那之前这里必须与 desktop 保持同步——
 * 改路径/入参时两边一起改，且契约类型都来自 @restaurant/shared，不会各写一套类型。
 */
const encodeQuery = (params: Record<string, unknown>): Record<string, unknown> => params;

export const posApi = {
  /** 桌台档案（读）：前厅配置在 web 端维护，App 只消费 */
  tables: (storeId: string) => http.get<DiningTable[]>(`/store/stores/${storeId}/tables`),

  /** 桌台会话：不传 status 返回全部（含待清台），App 首屏需要一次看全 */
  sessions: (query: ListTableSessionsQuery) =>
    http.get<TableSession[]>("/table-sessions", { params: encodeQuery({ ...query }) }),

  /** 会话详情：带 orders（含行快照与售后记录），收款/结账前展示"这桌点了什么"用 */
  sessionDetail: (id: string) => http.get<TableSession>(`/table-sessions/${id}`),

  /** 开台：partySize 1–99，后端校验桌台启用且无占用会话（同桌已有会话返回 409） */
  createSession: (input: CreateTableSessionInput) =>
    http.post<TableSession>("/table-sessions", input),

  /** 门店在售菜品（点单用）：只读，价格与沽清状态由后端按门店下发 */
  storeGoods: (storeId: string, params: Record<string, unknown> = {}) =>
    http.get<PageData<StoreGoods>>(`/store/stores/${storeId}/goods`, { params }),

  /**
   * 商品分类树（外带菜单按顶级分类分组用；只读，登录即可）。
   * 分类唯一真相是 categories 树 + goods.categoryId（旧 goods.category 文本列已在 0052 移除）。
   */
  categories: () => http.get<Category[]>("/store/categories"),

  /** 菜品可用规格（外带点单选规格用；只读，登录即可） */
  goodsSkus: (goodsId: string) => http.get<GoodsSku[]>(`/store/goods/${goodsId}/skus`),

  /** 菜品选项组（含选项，外带点单选口味用；只读，登录即可） */
  goodsOptionGroups: (goodsId: string) =>
    http.get<OptionGroup[]>(`/store/goods/${goodsId}/option-groups`),

  /**
   * 订单列表（按门店 + 状态 + 用餐方式分页）：
   * - 外带页「待收款外带单」取 status=CREATED 再按 isTakeoutOrder 过滤；
   * - 门店现场「外带」区传 dineType=TAKEOUT，避免把全店单量拉回来再筛。
   */
  orders: (query: {
    storeId: string;
    status?: OrderStatus;
    dineType?: (typeof ORDER_DINE_TYPES)[number];
    page?: number;
    pageSize?: number;
  }) => http.get<PageData<Order>>("/orders", { params: encodeQuery({ ...query }) }),

  /** 订单详情（含行快照）：现场外带区点开某一张外带单看菜品/备注/上菜 */
  orderDetail: (id: string) => http.get<Order>(`/orders/${id}`),

  /** 外带单标记/撤销菜品已上（显式 itemIds；仅 TAKEOUT 单可用，服务端返回最新订单详情） */
  setOrderItemsServed: (orderId: string, input: SetServedItemsInput) =>
    http.patch<Order>(`/orders/${orderId}/served-items`, input),

  /** 称重菜录入实际称重金额（金额必填，重量选填；仅未收款未上菜称重行可录） */
  updateOrderItemWeight: (orderId: string, itemId: string, input: UpdateOrderItemWeightInput) =>
    http.patch<Order>(`/orders/${orderId}/items/${itemId}/weight`, input),

  /** 落单：堂食传 tableSessionId 挂会话；外带（dineType=TAKEOUT）不传会话，金额由服务端按快照计算 */
  createOrder: (input: CreateOrderInput) => http.post<Order>("/orders", input),

  /** 收款：服务端算找零、记收款人快照；已收款订单会返回 ORDER_ALREADY_PAID */
  payOrder: (id: string, input: PayOrderInput) => http.post<Order>(`/orders/${id}/pay`, input),

  /**
   * 代客点单换票：员工令牌 → 一次性 ticket（120 秒、只能兑换一次）。
   * 票据交给 WebView 打开 H5 `/entry?ticket=…` 换成顾客凭证——员工令牌永远不进 WebView。
   * 会话须 OPEN（已结账待清台返回 409，需先重新开台）。
   */
  entryTicket: (sessionId: string) =>
    http.post<TableSessionEntryTicket>(`/table-sessions/${sessionId}/entry-ticket`, {}),

  /** 结账（会话级）：存在未收款订单时后端拒绝，需逐单收款 */
  settleSession: (id: string) => http.post<TableSession>(`/table-sessions/${id}/settle`),

  /** 清台：SETTLED → CLOSED */
  closeSession: (id: string) => http.post<TableSession>(`/table-sessions/${id}/close`),

  /** 结账后加菜：SETTLED → OPEN（需重新收款 + 结账；已清台不可重开） */
  reopenSession: (id: string) => http.post<TableSession>(`/table-sessions/${id}/reopen`),

  /**
   * 标记/撤销本桌指定菜品已上（显式 itemIds：并发加菜的新菜不会被误标已上）。
   * 服务端返回最新会话详情（含 orders 与 serving 进度），调用方直接回填缓存。
   */
  setServedItems: (sessionId: string, input: SetServedItemsInput) =>
    http.patch<TableSession>(`/table-sessions/${sessionId}/served-items`, input),

  /** 整桌等叫 / 叫起：员工最终决定；服务端返回最新会话详情并实时通知 KDS */
  setKitchenHold: (sessionId: string, input: SetKitchenHoldInput) =>
    http.patch<TableSession>(`/table-sessions/${sessionId}/kitchen-hold`, input),
};

export const posKeys = {
  all: ["pos"] as const,
  tables: (storeId: string) => [...posKeys.all, "tables", storeId] as const,
  sessions: (storeId: string) => [...posKeys.all, "sessions", storeId] as const,
  sessionDetail: (id: string) => [...posKeys.all, "session-detail", id] as const,
  storeGoods: (storeId: string) => [...posKeys.all, "goods", storeId] as const,
  categories: () => [...posKeys.all, "categories"] as const,
  goodsSkus: (goodsId: string) => [...posKeys.all, "skus", goodsId] as const,
  goodsOptionGroups: (goodsId: string) => [...posKeys.all, "option-groups", goodsId] as const,
  orders: (storeId: string, status: OrderStatus | "ALL") =>
    [...posKeys.all, "orders", storeId, status] as const,
  takeoutOrders: (storeId: string) => [...posKeys.all, "takeout-orders", storeId] as const,
  orderDetail: (id: string) => [...posKeys.all, "order-detail", id] as const,
};
