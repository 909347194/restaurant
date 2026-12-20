import type {
  ConsumerCart,
  ConsumerCartAddInput,
  ConsumerCartUpdateInput,
  ConsumerLoginInput,
  ConsumerLoginResult,
  ConsumerLogoutResult,
  ConsumerMember,
  ConsumerMemberOrderPage,
  ConsumerMemberOrdersQuery,
  ConsumerMenu,
  ConsumerQrResolveInput,
  ConsumerQrResolveResult,
  ConsumerSession,
  ConsumerStorePublic,
  ConsumerSubmitOrderInput,
  ConsumerSubmitOrderResult,
} from "@restaurant/shared";
import type { ConsumerAuthKind, HttpAdapter } from "./adapters.js";

export const CONSUMER_API_PREFIX = "/api/v1/consumer";

/** 顾客端 API service：H5 与未来小程序共用的同一套接口调用 */
export interface ConsumerApi {
  listStores(): Promise<ConsumerStorePublic[]>;
  getStore(storeId: string): Promise<ConsumerStorePublic>;
  /** 扫码解析；已登录时壳层可传 memberToken，后端会把 mid 写进签发的会话令牌 */
  resolveQr(
    input: ConsumerQrResolveInput,
    options?: { memberToken?: string | null },
  ): Promise<ConsumerQrResolveResult>;
  getSession(token: string): Promise<ConsumerSession>;
  getMenu(token: string): Promise<ConsumerMenu>;
  getCart(token: string): Promise<ConsumerCart>;
  addCartItem(token: string, input: ConsumerCartAddInput): Promise<ConsumerCart>;
  updateCartItem(token: string, itemId: string, input: ConsumerCartUpdateInput): Promise<ConsumerCart>;
  removeCartItem(token: string, itemId: string, opId: string): Promise<ConsumerCart>;
  clearCart(token: string, opId: string): Promise<ConsumerCart>;
  submitOrder(token: string, input: ConsumerSubmitOrderInput): Promise<ConsumerSubmitOrderResult>;
  /** 会员登录（公开接口）；带当前桌会话令牌时会同时返回带 mid 的新会话令牌 */
  login(input: ConsumerLoginInput, guestToken?: string | null): Promise<ConsumerLoginResult>;
  /** 会员登出：返回不带 mid 的新会话令牌（无桌会话时为 null），桌会话/购物车继续有效 */
  logout(guestToken?: string | null): Promise<ConsumerLogoutResult>;
  getMe(memberToken: string): Promise<ConsumerMember>;
  listMemberOrders(
    memberToken: string,
    query?: Partial<ConsumerMemberOrdersQuery>,
  ): Promise<ConsumerMemberOrderPage>;
}

/**
 * 注：HttpAdapter 负责注入 Authorization（游客令牌）与统一拆包/错误映射。
 * 公开 resolveQr 不携带令牌；其余方法由壳层 HttpAdapter 读取当前会话令牌。
 */
export function createConsumerApi(http: HttpAdapter): ConsumerApi {
  const auth = (token: string, kind: ConsumerAuthKind | null): void => {
    http.setAuthToken?.(token);
    http.setAuthKind?.(kind);
  };
  return {
    listStores() {
      auth("", null);
      return http.get<ConsumerStorePublic[]>(`${CONSUMER_API_PREFIX}/stores`);
    },
    getStore(storeId) {
      auth("", null);
      return http.get<ConsumerStorePublic>(
        `${CONSUMER_API_PREFIX}/stores/${encodeURIComponent(storeId)}`,
      );
    },
    resolveQr(input, options) {
      const memberToken = options?.memberToken ?? "";
      auth(memberToken, memberToken ? "member" : null);
      return http.post<ConsumerQrResolveResult>(`${CONSUMER_API_PREFIX}/qr/resolve`, input);
    },
    getSession(token) {
      auth(token, "guest");
      return http.get<ConsumerSession>(`${CONSUMER_API_PREFIX}/session`);
    },
    getMenu(token) {
      auth(token, "guest");
      return http.get<ConsumerMenu>(`${CONSUMER_API_PREFIX}/menu`);
    },
    getCart(token) {
      auth(token, "guest");
      return http.get<ConsumerCart>(`${CONSUMER_API_PREFIX}/cart`);
    },
    addCartItem(token, input) {
      auth(token, "guest");
      return http.post<ConsumerCart>(`${CONSUMER_API_PREFIX}/cart/items`, input);
    },
    updateCartItem(token, itemId, input) {
      auth(token, "guest");
      return http.patch<ConsumerCart>(
        `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`,
        input,
      );
    },
    removeCartItem(token, itemId, opId) {
      auth(token, "guest");
      return http.delete<ConsumerCart>(
        `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`,
        { opId },
      );
    },
    clearCart(token, opId) {
      auth(token, "guest");
      return http.delete<ConsumerCart>(`${CONSUMER_API_PREFIX}/cart`, { opId });
    },
    submitOrder(token, input) {
      auth(token, "guest");
      return http.post<ConsumerSubmitOrderResult>(`${CONSUMER_API_PREFIX}/orders`, input);
    },
    login(input, guestToken) {
      const token = guestToken ?? "";
      auth(token, token ? "guest" : null);
      return http.post<ConsumerLoginResult>(`${CONSUMER_API_PREFIX}/auth/login`, input);
    },
    logout(guestToken) {
      const token = guestToken ?? "";
      auth(token, token ? "guest" : null);
      return http.post<ConsumerLogoutResult>(`${CONSUMER_API_PREFIX}/auth/logout`);
    },
    getMe(memberToken) {
      auth(memberToken, "member");
      return http.get<ConsumerMember>(`${CONSUMER_API_PREFIX}/me`);
    },
    listMemberOrders(memberToken, query) {
      auth(memberToken, "member");
      const params = new URLSearchParams();
      if (query?.page !== undefined) params.set("page", String(query.page));
      if (query?.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
      const qs = params.toString();
      return http.get<ConsumerMemberOrderPage>(
        `${CONSUMER_API_PREFIX}/me/orders${qs ? `?${qs}` : ""}`,
      );
    },
  };
}

/** 移除购物车项路径拼接（供壳层自定义调用时复用） */
export function cartItemPath(itemId: string): string {
  return `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`;
}

