import type {
  ConsumerCart,
  ConsumerCartAddInput,
  ConsumerCartUpdateInput,
  ConsumerMenu,
  ConsumerQrResolveInput,
  ConsumerQrResolveResult,
  ConsumerSession,
  ConsumerStorePublic,
  ConsumerSubmitOrderInput,
  ConsumerSubmitOrderResult,
} from "@restaurant/shared";
import type { HttpAdapter } from "./adapters.js";

export const CONSUMER_API_PREFIX = "/api/v1/consumer";

/** 顾客端 API service：H5 与未来小程序共用的同一套接口调用 */
export interface ConsumerApi {
  listStores(): Promise<ConsumerStorePublic[]>;
  getStore(storeId: string): Promise<ConsumerStorePublic>;
  resolveQr(input: ConsumerQrResolveInput): Promise<ConsumerQrResolveResult>;
  getSession(token: string): Promise<ConsumerSession>;
  getMenu(token: string): Promise<ConsumerMenu>;
  getCart(token: string): Promise<ConsumerCart>;
  addCartItem(token: string, input: ConsumerCartAddInput): Promise<ConsumerCart>;
  updateCartItem(token: string, itemId: string, input: ConsumerCartUpdateInput): Promise<ConsumerCart>;
  removeCartItem(token: string, itemId: string, opId: string): Promise<ConsumerCart>;
  clearCart(token: string, opId: string): Promise<ConsumerCart>;
  submitOrder(token: string, input: ConsumerSubmitOrderInput): Promise<ConsumerSubmitOrderResult>;
}

/**
 * 注：HttpAdapter 负责注入 Authorization（游客令牌）与统一拆包/错误映射。
 * 公开 resolveQr 不携带令牌；其余方法由壳层 HttpAdapter 读取当前会话令牌。
 */
export function createConsumerApi(http: HttpAdapter): ConsumerApi {
  const auth = (token: string): void => {
    if (typeof (http as { setAuthToken?: (t: string | null) => void }).setAuthToken === "function") {
      (http as { setAuthToken?: (t: string | null) => void }).setAuthToken!(token);
    }
  };
  return {
    listStores() {
      auth("");
      return http.get<ConsumerStorePublic[]>(`${CONSUMER_API_PREFIX}/stores`);
    },
    getStore(storeId) {
      auth("");
      return http.get<ConsumerStorePublic>(
        `${CONSUMER_API_PREFIX}/stores/${encodeURIComponent(storeId)}`,
      );
    },
    resolveQr(input) {
      auth("");
      return http.post<ConsumerQrResolveResult>(`${CONSUMER_API_PREFIX}/qr/resolve`, input);
    },
    getSession(token) {
      auth(token);
      return http.get<ConsumerSession>(`${CONSUMER_API_PREFIX}/session`);
    },
    getMenu(token) {
      auth(token);
      return http.get<ConsumerMenu>(`${CONSUMER_API_PREFIX}/menu`);
    },
    getCart(token) {
      auth(token);
      return http.get<ConsumerCart>(`${CONSUMER_API_PREFIX}/cart`);
    },
    addCartItem(token, input) {
      auth(token);
      return http.post<ConsumerCart>(`${CONSUMER_API_PREFIX}/cart/items`, input);
    },
    updateCartItem(token, itemId, input) {
      auth(token);
      return http.patch<ConsumerCart>(
        `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`,
        input,
      );
    },
    removeCartItem(token, itemId, opId) {
      auth(token);
      return http.delete<ConsumerCart>(
        `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`,
        { opId },
      );
    },
    clearCart(token, opId) {
      auth(token);
      return http.delete<ConsumerCart>(`${CONSUMER_API_PREFIX}/cart`, { opId });
    },
    submitOrder(token, input) {
      auth(token);
      return http.post<ConsumerSubmitOrderResult>(`${CONSUMER_API_PREFIX}/orders`, input);
    },
  };
}

/** 移除购物车项路径拼接（供壳层自定义调用时复用） */
export function cartItemPath(itemId: string): string {
  return `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`;
}

