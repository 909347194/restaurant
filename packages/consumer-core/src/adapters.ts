/**
 * 壳适配器接口：consumer-core 不依赖 Vue / React / axios / Socket.IO / localStorage。
 * H5 壳（web-consumer）与未来小程序壳各自注入实现。
 */

export type ConsumerAuthKind = "guest" | "member" | "inquiry";

export interface HttpAdapter {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  delete<T>(path: string, query?: Record<string, string>): Promise<T>;
  /** 壳层注入当前请求令牌；consumer-core 按调用自动设置 */
  setAuthToken?(token: string | null): void;
  /** 壳层据此区分游客/会员 401 处理（会员 401 只清会员态，不影响桌会话） */
  setAuthKind?(kind: ConsumerAuthKind | null): void;
}

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type RealtimeStatus = "connected" | "disconnected" | "reconnecting";

export interface RealtimeHandlers {
  /** 服务端推送的任意事件（事件名 + payload） */
  onEvent(event: string, payload: unknown): void;
  onStatus?(status: RealtimeStatus): void;
}

export interface RealtimeConnection {
  disconnect(): void;
}

export interface RealtimeAdapter {
  /** 使用游客令牌建立实时通道；重连由适配器负责 */
  connect(token: string, handlers: RealtimeHandlers): RealtimeConnection;
}

/**
 * 顾客聊天图片适配器（壳层注入，consumer-core 不依赖 File / Blob / Taro）：
 * - upload：上传单张图片（H5=FormData / 小程序=Taro.uploadFile），必须带游客令牌；
 * - resolve：换取可直接给 <img>/<Image> 用的 src（H5=带令牌取 blob→objectURL；小程序=downloadFile→tempFilePath）；
 * - release：可选，H5 用来 revokeObjectURL，避免缓存淘汰/卸载后泄漏。
 */
export interface GuestChatMediaAdapter {
  upload(token: string, file: unknown): Promise<import("@restaurant/shared").GuestChatMediaUploadResult>;
  resolve(token: string, mediaId: string): Promise<string>;
  release?(src: string): void;
}

/** 可按接口路径实例化的图片适配器（桌聊图片走 /consumer/chat/media，门店咨询走 /consumer/store-chat/media） */
export type ChatMediaAdapterFactory = (options?: { mediaPath?: string }) => GuestChatMediaAdapter;
