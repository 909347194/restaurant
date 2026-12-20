/**
 * KDS 壳适配器接口：kds 核心不依赖 Vue / axios / Socket.IO / 具体身份来源。
 *
 * KDS 是"一套能力、两个部署点"：
 * - web-management /kds：管理端登录身份 + 门店下拉（数据范围内跨店查看）+ 只读；
 * - desktop-cashier 第二屏：主进程签发的设备身份 + 锁定本店 + 后厨免登录。
 * 两端注入各自的 HttpAdapter / RealtimeAdapter，展示与实时翻译逻辑只在 kds 包维护一份。
 */
export interface HttpAdapter {
  get<T>(path: string, query?: Record<string, string | string[]>): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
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

/**
 * 实时适配器：connect 由壳层建立 Socket.IO 连接并做鉴权/重连；
 * 加入门店 Room 的时机由 shell 在 READY 后处理（见各端 socket 封装）。
 */
export interface RealtimeAdapter {
  connect(handlers: RealtimeHandlers): RealtimeConnection;
  /** 切换订阅门店（跨店账号切换 / 第二屏锁定本店时调用） */
  subscribeStore?(storeId: string): void;
}
