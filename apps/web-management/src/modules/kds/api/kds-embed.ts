/**
 * App 内嵌后厨看板（/kds/entry）专用请求层与实时层。
 *
 * 与管理端登录态完全隔离：不读写 session、不带 refresh Cookie、401 不续期/不跳登录；
 * 只用一次性 ticket 换出的只读 KDS 令牌（仅可访问 /kds/tickets、/kds/config 与 KDS 实时事件）。
 */
import axios from "axios";
import { io } from "socket.io-client";
import {
  API_VERSION,
  SOCKET_EVENTS,
  SUCCESS_CODE,
  type ApiResponse,
  type KdsConfigEventPayload,
  type KdsEmbedSession,
  type KdsTicketEventPayload,
} from "@restaurant/shared";
import type { HttpAdapter, RealtimeAdapter, RealtimeConnection } from "@restaurant/kds";

const BASE_URL = `/api/${API_VERSION}`;
const bare = axios.create({ baseURL: BASE_URL, timeout: 15_000 });

function messageFromAxiosError(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data as Partial<ApiResponse<unknown>> | undefined;
    if (typeof body?.message === "string" && body.message.trim()) return body.message.trim();
    if (!error.response) return "网络异常，请检查网络后重试";
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

/** 用一次性票据兑换只读 KDS 会话（公开接口；失败提示回到 App 重新进入） */
export async function exchangeKdsEmbedTicket(ticket: string): Promise<KdsEmbedSession> {
  try {
    const res = await bare.post<ApiResponse<KdsEmbedSession>>("/kds/embed-session", { ticket });
    const body = res.data;
    if (!body || body.code !== SUCCESS_CODE) {
      throw new Error(body?.message?.trim() || "后厨入口已失效，请返回门店重新进入后厨");
    }
    return body.data as KdsEmbedSession;
  } catch (error) {
    if (error instanceof Error && !axios.isAxiosError(error)) throw error;
    throw new Error(
      messageFromAxiosError(error, "后厨入口已失效，请返回门店重新进入后厨"),
      { cause: error },
    );
  }
}

/** 内嵌只读会话失效（过期/员工改密/被停用）：入口页据此提示 App 重新换票 */
export class KdsEmbedAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KdsEmbedAuthError";
  }
}

/** 只读 KDS 接口适配器：固定携带内嵌会话令牌，自行拆包，不走管理端拦截器 */
export function createKdsEmbedHttpAdapter(token: string): HttpAdapter {
  const client = axios.create({
    baseURL: BASE_URL,
    timeout: 15_000,
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  });

  return {
    async get<T>(path: string, query?: Record<string, string | string[]>): Promise<T> {
      try {
        const res = await client.get<ApiResponse<T>>(path, { params: query });
        const body = res.data;
        if (!body || body.code !== SUCCESS_CODE) {
          throw new Error(body?.message?.trim() || "加载失败，请稍后重试");
        }
        return body.data as T;
      } catch (error) {
        if (error instanceof KdsEmbedAuthError) throw error;
        if (error instanceof Error && !axios.isAxiosError(error)) throw error;
        const message = messageFromAxiosError(error, "加载失败，请稍后重试");
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (status === 401 || status === 403) throw new KdsEmbedAuthError(message);
        throw new Error(message, { cause: error });
      }
    },
  };
}

/**
 * 内嵌看板实时适配器：独立 Socket.IO 连接，用内嵌令牌握手。
 * 服务端据此连接只加入 KDS 专属 Room，无需也不允许 JOIN_STORE / 打印 / 群语音等员工事件。
 */
export function createKdsEmbedRealtimeAdapter(token: string): RealtimeAdapter {
  return {
    connect(handlers): RealtimeConnection {
      const socket = io({
        path: "/socket.io",
        transports: ["websocket", "polling"],
        auth: { token: `Bearer ${token}` },
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 10_000,
      });

      socket.on(SOCKET_EVENTS.READY, () => handlers.onStatus?.("connected"));
      socket.on("disconnect", () => handlers.onStatus?.("disconnected"));
      socket.io.on("reconnect_attempt", () => handlers.onStatus?.("reconnecting"));
      socket.on("connect_error", (err: Error) => {
        handlers.onStatus?.("disconnected");
        // 令牌过期/失效：停止无限重连；页面由接口 401 兜底提示重新进入
        if (err.message?.startsWith("UNAUTHORIZED")) socket.disconnect();
      });
      socket.on(SOCKET_EVENTS.KDS_TICKET_NEW, (payload: KdsTicketEventPayload) => {
        handlers.onEvent(SOCKET_EVENTS.KDS_TICKET_NEW, payload);
      });
      socket.on(SOCKET_EVENTS.KDS_TICKET_CHANGED, (payload: KdsTicketEventPayload) => {
        handlers.onEvent(SOCKET_EVENTS.KDS_TICKET_CHANGED, payload);
      });
      socket.on(SOCKET_EVENTS.KDS_CONFIG_CHANGED, (payload: KdsConfigEventPayload) => {
        handlers.onEvent(SOCKET_EVENTS.KDS_CONFIG_CHANGED, payload);
      });

      return {
        disconnect() {
          socket.removeAllListeners();
          socket.io.off("reconnect_attempt");
          socket.disconnect();
        },
      };
    },
  };
}
