/**
 * 桌面端 KDS 壳适配：把第二屏的设备身份与通道接进 @restaurant/kds 共享核心。
 *
 * - HttpAdapter：独立 axios 实例（不污染收银台的 session/refresh 流程），凭证取自主进程
 *   auth:bootstrap 签发的短期 access token；401 时重新 bootstrap 一次再重试，全程不持有 refresh token；
 * - RealtimeAdapter：Socket.IO 以设备 token 鉴权，重连后重新订阅本店 Room，只关心 KDS 工单事件。
 *
 * 门店锁定为设备身份门店：后厨无需登录，也不能跨店切换（跨店请走 web-management 的 KDS 查看页）。
 */
import axios, { type AxiosRequestConfig } from "axios";
import { io, type Socket } from "socket.io-client";
import { reactive } from "vue";
import {
  API_VERSION,
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  SUCCESS_CODE,
  type ApiResponse,
  type KdsTicketEventPayload,
} from "@restaurant/shared";
import type { HttpAdapter, RealtimeAdapter } from "@restaurant/kds";
import { desktop } from "@/shared/bridge";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
const BASE_URL = `${API_BASE}/api/${API_VERSION}`;

/**
 * 第二屏设备会话：由 KdsView 在 bootstrap 成功后写入；续期成功后原地更新。
 * 必须是响应式对象——KdsView 用 computed(() => kdsDevice.storeId) 驱动 queryKey/queryFn，
 * 普通对象属性变更不会触发重算，会让工单查询永远读到空 storeId（后厨大屏恒为 0 单）。
 */
export const kdsDevice = reactive({
  token: "",
  storeId: "",
});

/** 向主进程取短期设备凭证；成功则更新内存会话，失败（未登录/总部账号）返回 false */
export async function bootstrapKdsDevice(): Promise<boolean> {
  const result = await desktop.auth.bootstrap();
  if (!result.token || !result.identity?.storeId) return false;
  kdsDevice.token = result.token;
  kdsDevice.storeId = result.identity.storeId;
  return true;
}

const client = axios.create({ baseURL: BASE_URL, timeout: 15_000 });

client.interceptors.request.use((config) => {
  if (kdsDevice.token) config.headers.set("Authorization", `Bearer ${kdsDevice.token}`);
  return config;
});

client.interceptors.response.use(
  (res) => {
    const envelope = res.data as Partial<ApiResponse<unknown>> | undefined;
    if (envelope && typeof envelope.code === "number" && "data" in envelope) {
      if (envelope.code === SUCCESS_CODE) {
        res.data = envelope.data;
        return res;
      }
      return Promise.reject(new Error(envelope.message || "请求失败"));
    }
    return res;
  },
  async (err) => {
    const original = err.config as (AxiosRequestConfig & { _kdsRetried?: boolean }) | undefined;
    if (err.response?.status === 401 && original && !original._kdsRetried) {
      original._kdsRetried = true;
      const renewed = await bootstrapKdsDevice();
      if (renewed) {
        original.headers = { ...(original.headers ?? {}), Authorization: `Bearer ${kdsDevice.token}` };
        return client.request(original);
      }
    }
    return Promise.reject(err);
  },
);

export const kdsHttpAdapter: HttpAdapter = {
  get<T>(path: string, query?: Record<string, string | string[]>) {
    return client.get<T>(path, { params: query }).then((r) => r.data);
  },
};

/** 建立第二屏实时通道；连接生命周期由本适配器负责，事件翻译交给共享层 connectKdsRealtime */
export function createDesktopKdsRealtimeAdapter(): RealtimeAdapter {
  let socket: Socket | null = null;

  return {
    connect(handlers) {
      if (!socket) {
        socket = io(API_BASE || undefined, {
          path: "/socket.io",
          auth: { token: kdsDevice.token },
          transports: ["websocket", "polling"],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 8000,
        });
      }
      const s = socket;

      const onConnect = () => {
        handlers.onStatus?.("connected");
        // 单店账号进连即自动入本店 Room；这里显式 join 一次，兼容跨店账号设备身份
        if (kdsDevice.storeId) {
          s.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId: kdsDevice.storeId });
        }
      };
      const onDisconnect = () => handlers.onStatus?.("disconnected");
      const onReconnectAttempt = () => handlers.onStatus?.("reconnecting");
      const onNew = (payload: KdsTicketEventPayload) =>
        handlers.onEvent(SOCKET_EVENTS.KDS_TICKET_NEW, payload);
      const onChanged = (payload: KdsTicketEventPayload) =>
        handlers.onEvent(SOCKET_EVENTS.KDS_TICKET_CHANGED, payload);
      const onConfig = (payload: unknown) =>
        handlers.onEvent(SOCKET_EVENTS.KDS_CONFIG_CHANGED, payload);

      s.on("connect", onConnect);
      s.on("disconnect", onDisconnect);
      s.io.on("reconnect_attempt", onReconnectAttempt);
      s.on(SOCKET_EVENTS.KDS_TICKET_NEW, onNew);
      s.on(SOCKET_EVENTS.KDS_TICKET_CHANGED, onChanged);
      s.on(SOCKET_EVENTS.KDS_CONFIG_CHANGED, onConfig);

      return {
        disconnect() {
          s.off("connect", onConnect);
          s.off("disconnect", onDisconnect);
          s.io.off("reconnect_attempt", onReconnectAttempt);
          s.off(SOCKET_EVENTS.KDS_TICKET_NEW, onNew);
          s.off(SOCKET_EVENTS.KDS_TICKET_CHANGED, onChanged);
          s.off(SOCKET_EVENTS.KDS_CONFIG_CHANGED, onConfig);
          s.disconnect();
          socket = null;
        },
      };
    },
    subscribeStore(storeId) {
      socket?.emit(SOCKET_CLIENT_EVENTS.JOIN_STORE, { storeId });
    },
  };
}
