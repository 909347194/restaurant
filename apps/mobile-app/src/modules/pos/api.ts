import type {
  CreateOrderInput,
  DiningTable,
  ListTableSessionsQuery,
  Order,
  PageData,
  PayOrderInput,
  StoreGoods,
  TableSession,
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

  sessionDetail: (id: string) => http.get<TableSession>(`/table-sessions/${id}`),

  /** 门店在售菜品（点单用）：只读，价格与沽清状态由后端按门店下发 */
  storeGoods: (storeId: string, params: Record<string, unknown> = {}) =>
    http.get<PageData<StoreGoods>>(`/store/stores/${storeId}/goods`, { params }),

  /** 落单：tableSessionId 必传（堂食挂会话），金额由服务端按快照计算 */
  createOrder: (input: CreateOrderInput) => http.post<Order>("/orders", input),

  /** 收款：服务端算找零、记收款人快照；已收款订单会返回 ORDER_ALREADY_PAID */
  payOrder: (id: string, input: PayOrderInput) => http.post<Order>(`/orders/${id}/pay`, input),

  /** 结账（会话级）：存在未收款订单时后端拒绝，需逐单收款 */
  settleSession: (id: string) => http.post<TableSession>(`/table-sessions/${id}/settle`),

  /** 清台：SETTLED → CLOSED */
  closeSession: (id: string) => http.post<TableSession>(`/table-sessions/${id}/close`),
};

export const posKeys = {
  all: ["pos"] as const,
  tables: (storeId: string) => [...posKeys.all, "tables", storeId] as const,
  sessions: (storeId: string) => [...posKeys.all, "sessions", storeId] as const,
  storeGoods: (storeId: string) => [...posKeys.all, "goods", storeId] as const,
};
