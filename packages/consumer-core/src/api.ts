import type {
  GuestChatMediaUploadResult,
  GuestChatMessage,
  GuestChatMessagesPage,
  GuestChatSendInput,
  GuestChatState,
  ConsumerAnalyticsBatchInput,
  ConsumerAnalyticsBatchResult,
  ConsumerAnalyticsEvent,
  ConsumerCart,
  ConsumerCartAddInput,
  ConsumerCartUpdateInput,
  ConsumerEntryExchangeInput,
  ConsumerEntryExchangeResult,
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
  ConsumerSessionPartySizeUpdateInput,
  ConsumerStorePublic,
  ConsumerSubmitOrderInput,
  ConsumerSubmitOrderResult,
  StoreInquiryCreateThreadInput,
  StoreInquiryThreadResult,
} from "@restaurant/shared";
import { ERROR_CODES } from "@restaurant/shared/constants";
import type { ConsumerAuthKind, GuestChatMediaAdapter, HttpAdapter } from "./adapters.js";
import { ConsumerApiError } from "./errors.js";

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
  /**
   * 员工代客点单：用 App 签发的一次性换票换出游客凭证（公开、无需令牌）。
   * 换票 120 秒有效且只能兑换一次；失败统一提示「回 App 重新发起代客点单」。
   */
  exchangeEntry(input: ConsumerEntryExchangeInput): Promise<ConsumerEntryExchangeResult>;
  getSession(token: string): Promise<ConsumerSession>;
  /** 同桌修改用餐人数（仅 OPEN 会话；成功后返回最新会话读模型） */
  updatePartySize(
    token: string,
    input: ConsumerSessionPartySizeUpdateInput,
  ): Promise<ConsumerSession>;
  /**
   * 顾客自助起菜：把本桌「稍后上菜」的未叫起订单改为立即制作（不再依赖服务聊天）。
   * 幂等；服务端同步通知顾客端、员工 App 现场与 KDS。
   */
  callUpOrders(token: string): Promise<ConsumerSession>;
  getMenu(token: string): Promise<ConsumerMenu>;
  getCart(token: string): Promise<ConsumerCart>;
  addCartItem(token: string, input: ConsumerCartAddInput): Promise<ConsumerCart>;
  updateCartItem(
    token: string,
    itemId: string,
    input: ConsumerCartUpdateInput,
  ): Promise<ConsumerCart>;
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
  /** 最小埋点事件批量上报（公开接口；携带游客令牌时服务端自动关联门店/会话） */
  trackEvents(
    events: ConsumerAnalyticsEvent[],
    guestToken?: string | null,
  ): Promise<ConsumerAnalyticsBatchResult>;

  // ---------- 顾客桌台聊天（设计 2026-12-22 §6.1） ----------

  /** 本桌聊天状态：关闭态也返回 200（canSend=false），会话失效才 401 */
  getGuestChat(token: string): Promise<GuestChatState>;
  /** 本桌历史（正序）；beforeSeq = 上一页最早一条 seq 游标；关闭后返回 GUEST_CHAT_SESSION_CLOSED */
  listGuestChatMessages(
    token: string,
    query?: { beforeSeq?: number; limit?: number },
  ): Promise<GuestChatMessagesPage>;
  /** 发文字/图片消息；clientMsgId 幂等键，重试必须复用同一个 */
  sendGuestChatMessage(token: string, input: GuestChatSendInput): Promise<GuestChatMessage>;
  /** 上传单张聊天图片（依赖壳层注入的 GuestChatMediaAdapter；未注入时抛 GUEST_CHAT_MEDIA_INVALID） */
  uploadGuestChatMedia(token: string, file: unknown): Promise<GuestChatMediaUploadResult>;
  /** 读取聊天图片的可展示 src（带令牌；同样依赖壳层适配器） */
  resolveGuestChatMedia(token: string, mediaId: string): Promise<string>;
  /** 当前壳是否具备图片收发能力（未注入媒体适配器 = false，壳层应隐藏图片按钮） */
  readonly supportsGuestChatMedia: boolean;

  // ---------- 门店咨询（联系门店，未扫码即可发起） ----------

  /** 按门店创建咨询线程；带会员令牌时服务端记录会员归属，便于后续跨设备恢复 */
  createStoreInquiryThread(
    input: StoreInquiryCreateThreadInput,
    options?: { memberToken?: string | null },
  ): Promise<StoreInquiryThreadResult>;
  /** 本咨询线程状态（复用 GuestChatState 结构；sessionId 填 threadId、tableName 为访客标签） */
  getStoreInquiryChat(token: string): Promise<GuestChatState>;
  listStoreInquiryMessages(
    token: string,
    query?: { beforeSeq?: number; limit?: number },
  ): Promise<GuestChatMessagesPage>;
  sendStoreInquiryMessage(token: string, input: GuestChatSendInput): Promise<GuestChatMessage>;
  uploadStoreInquiryMedia(token: string, file: unknown): Promise<GuestChatMediaUploadResult>;
  resolveStoreInquiryMedia(token: string, mediaId: string): Promise<string>;
  readonly supportsStoreInquiryMedia: boolean;
}

/** createConsumerApi 可选依赖：聊天图片适配器由各壳注入 */
export interface ConsumerApiOptions {
  /** 桌台聊天图片适配器（默认 /consumer/chat/media） */
  media?: GuestChatMediaAdapter;
  /** 门店咨询图片适配器（/consumer/store-chat/media）；未注入时咨询页隐藏图片按钮 */
  inquiryMedia?: GuestChatMediaAdapter;
}

/**
 * 注：HttpAdapter 负责注入 Authorization（游客令牌）与统一拆包/错误映射。
 * 公开 resolveQr 不携带令牌；其余方法由壳层 HttpAdapter 读取当前会话令牌。
 */
export function createConsumerApi(http: HttpAdapter, options?: ConsumerApiOptions): ConsumerApi {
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
    exchangeEntry(input) {
      auth("", null);
      return http.post<ConsumerEntryExchangeResult>(`${CONSUMER_API_PREFIX}/entry/exchange`, input);
    },
    getSession(token) {
      auth(token, "guest");
      return http.get<ConsumerSession>(`${CONSUMER_API_PREFIX}/session`);
    },
    updatePartySize(token, input) {
      auth(token, "guest");
      return http.patch<ConsumerSession>(`${CONSUMER_API_PREFIX}/session/party-size`, input);
    },
    callUpOrders(token) {
      auth(token, "guest");
      return http.post<ConsumerSession>(`${CONSUMER_API_PREFIX}/session/call-up`);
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
    trackEvents(events, guestToken) {
      const token = guestToken ?? "";
      auth(token, token ? "guest" : null);
      const body: ConsumerAnalyticsBatchInput = { events };
      return http.post<ConsumerAnalyticsBatchResult>(`${CONSUMER_API_PREFIX}/events`, body);
    },
    getGuestChat(token) {
      auth(token, "guest");
      return http.get<GuestChatState>(`${CONSUMER_API_PREFIX}/chat`);
    },
    listGuestChatMessages(token, query) {
      auth(token, "guest");
      const params = new URLSearchParams();
      if (query?.beforeSeq !== undefined) params.set("beforeSeq", String(query.beforeSeq));
      if (query?.limit !== undefined) params.set("limit", String(query.limit));
      const qs = params.toString();
      return http.get<GuestChatMessagesPage>(
        `${CONSUMER_API_PREFIX}/chat/messages${qs ? `?${qs}` : ""}`,
      );
    },
    sendGuestChatMessage(token, input) {
      auth(token, "guest");
      return http.post<GuestChatMessage>(`${CONSUMER_API_PREFIX}/chat/messages`, input);
    },
    uploadGuestChatMedia(token, file) {
      auth(token, "guest");
      if (!options?.media) {
        return Promise.reject(
          new ConsumerApiError("当前版本暂不支持图片消息", ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, 400),
        );
      }
      return options.media.upload(token, file);
    },
    resolveGuestChatMedia(token, mediaId) {
      auth(token, "guest");
      if (!options?.media) {
        return Promise.reject(
          new ConsumerApiError("当前版本暂不支持图片消息", ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, 400),
        );
      }
      return options.media.resolve(token, mediaId);
    },
    supportsGuestChatMedia: Boolean(options?.media),

    createStoreInquiryThread(input, options) {
      const memberToken = options?.memberToken ?? "";
      auth(memberToken, memberToken ? "member" : null);
      return http.post<StoreInquiryThreadResult>(`${CONSUMER_API_PREFIX}/store-chat/threads`, input);
    },
    getStoreInquiryChat(token) {
      auth(token, "inquiry");
      return http.get<GuestChatState>(`${CONSUMER_API_PREFIX}/store-chat`);
    },
    listStoreInquiryMessages(token, query) {
      auth(token, "inquiry");
      const params = new URLSearchParams();
      if (query?.beforeSeq !== undefined) params.set("beforeSeq", String(query.beforeSeq));
      if (query?.limit !== undefined) params.set("limit", String(query.limit));
      const qs = params.toString();
      return http.get<GuestChatMessagesPage>(
        `${CONSUMER_API_PREFIX}/store-chat/messages${qs ? `?${qs}` : ""}`,
      );
    },
    sendStoreInquiryMessage(token, input) {
      auth(token, "inquiry");
      return http.post<GuestChatMessage>(`${CONSUMER_API_PREFIX}/store-chat/messages`, input);
    },
    uploadStoreInquiryMedia(token, file) {
      auth(token, "inquiry");
      if (!options?.inquiryMedia) {
        return Promise.reject(
          new ConsumerApiError("当前版本暂不支持图片消息", ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, 400),
        );
      }
      return options.inquiryMedia.upload(token, file);
    },
    resolveStoreInquiryMedia(token, mediaId) {
      auth(token, "inquiry");
      if (!options?.inquiryMedia) {
        return Promise.reject(
          new ConsumerApiError("当前版本暂不支持图片消息", ERROR_CODES.GUEST_CHAT_MEDIA_INVALID, 400),
        );
      }
      return options.inquiryMedia.resolve(token, mediaId);
    },
    supportsStoreInquiryMedia: Boolean(options?.inquiryMedia),
  };
}

export interface TrackConsumerEventOptions {
  /** 当前桌游客令牌（可选）：携带后后端会把事件归到对应门店/桌会话 */
  token?: string | null;
  platform?: ConsumerAnalyticsEvent["platform"];
}

/** 埋点便捷方法：fire-and-forget，任何网络/服务端失败都静默吞掉，不影响主流程 */
export function trackConsumerEvent(
  api: Pick<ConsumerApi, "trackEvents">,
  name: string,
  props: Record<string, unknown> = {},
  options?: TrackConsumerEventOptions,
): Promise<void> {
  const event: ConsumerAnalyticsEvent = {
    name,
    props,
    ...(options?.platform ? { platform: options.platform } : {}),
    at: new Date().toISOString(),
  };
  return api
    .trackEvents([event], options?.token ?? null)
    .then(() => undefined)
    .catch(() => undefined);
}

/** 移除购物车项路径拼接（供壳层自定义调用时复用） */
export function cartItemPath(itemId: string): string {
  return `${CONSUMER_API_PREFIX}/cart/items/${encodeURIComponent(itemId)}`;
}
