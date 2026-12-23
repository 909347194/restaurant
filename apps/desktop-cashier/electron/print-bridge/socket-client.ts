/**
 * 打印桥 Socket.IO 客户端（对齐云端 socket.gateway）：
 * - 握手鉴权：auth.token = `Bearer <员工 access token>`（动态函数，每次重连都取最新令牌）；
 * - 连上后服务端推 socket:ready → 注册打印客户端（print:client:register）触发重连补发；
 * - 收 print:task:dispatch 下发任务，回 print:task:ack 回执。
 */
import { io, type Socket } from "socket.io-client";
import {
  BRIDGE_SOCKET_EVENTS,
  printDispatchPayloadSchema,
  type PrintAckPayload,
  type PrintDispatchPayload,
  type RegisterPrintClientResult,
} from "@ipc/print-contract";
import type { BridgeSocketState } from "@ipc/ipc";

export interface BridgeSocketOptions {
  serverUrl: string;
  /** 每次握手/重连时调用：返回最新 access token（过期自动刷新），null 表示会话失效 */
  getToken: () => Promise<string | null>;
  onReady: () => void;
  onDispatch: (payload: PrintDispatchPayload) => void;
  /** 云端有待打任务提示：用重新注册（register）幂等拉取 PENDING */
  onHint?: () => void;
  onStateChange: (state: BridgeSocketState) => void;
  onError: (message: string) => void;
  onAuthLost: () => void;
}

export class BridgeSocket {
  private readonly options: BridgeSocketOptions;
  private socket: Socket | null = null;

  constructor(options: BridgeSocketOptions) {
    this.options = options;
  }

  connect(): void {
    this.disconnect();
    this.options.onStateChange("CONNECTING");
    const socket = io(this.options.serverUrl.replace(/\/+$/, ""), {
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 15_000,
      timeout: 8_000,
      transports: ["websocket", "polling"],
      // auth 支持函数形式：每次（重）连都会重新取令牌，避免长连接过期后重连失败
      auth: (cb: (data: Record<string, unknown>) => void) => {
        void this.options
          .getToken()
          .then((token) => {
            if (!token) {
              this.options.onAuthLost();
              cb({});
              return;
            }
            cb({ token: `Bearer ${token}` });
          })
          .catch(() => cb({}));
      },
    });
    this.socket = socket;

    socket.on(BRIDGE_SOCKET_EVENTS.READY, () => {
      this.options.onStateChange("CONNECTED");
      this.options.onReady();
    });

    socket.on("disconnect", () => {
      this.options.onStateChange("RECONNECTING");
    });

    socket.on("connect_error", (err: Error) => {
      const message = err.message || "连接失败";
      if (message.includes("UNAUTHORIZED")) {
        // 令牌过期/失效：让上层作废缓存令牌，下次重连会用 refresh 换新令牌
        this.options.onAuthLost();
        this.options.onError("云端鉴权失败，正在尝试续期会话");
      } else {
        this.options.onError(`打印桥连接失败：${message}`);
      }
      this.options.onStateChange("RECONNECTING");
    });

    socket.on(BRIDGE_SOCKET_EVENTS.PRINT_TASK_HINT, () => {
      this.options.onHint?.();
    });

    socket.on(BRIDGE_SOCKET_EVENTS.PRINT_TASK_DISPATCH, (raw: unknown) => {
      const parsed = printDispatchPayloadSchema.safeParse(raw);
      if (!parsed.success) {
        this.options.onError(
          `收到格式不合法的打印任务：${parsed.error.issues[0]?.message ?? "未知错误"}`,
        );
        return;
      }
      this.options.onDispatch(parsed.data);
    });
  }

  get connected(): boolean {
    return Boolean(this.socket?.connected);
  }

  /** 注册打印客户端并拉取本店 PENDING 任务（重连补发） */
  register(input: {
    clientId: string;
    storeId: string;
    printerCodes?: string[];
  }): Promise<RegisterPrintClientResult> {
    return new Promise((resolve) => {
      const socket = this.socket;
      if (!socket?.connected) {
        resolve({ ok: false, dispatched: 0 });
        return;
      }
      socket
        .timeout(8_000)
        .emit(
          BRIDGE_SOCKET_EVENTS.REGISTER_PRINT_CLIENT,
          input,
          (err: Error | null, result?: RegisterPrintClientResult) => {
            if (err || !result) resolve({ ok: false, dispatched: 0 });
            else resolve(result);
          },
        );
    });
  }

  /** 回执云端：按 taskNo 幂等推进状态机；返回是否被受理 */
  ack(payload: PrintAckPayload): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = this.socket;
      if (!socket?.connected) {
        resolve(false);
        return;
      }
      socket
        .timeout(5_000)
        .emit(
          BRIDGE_SOCKET_EVENTS.PRINT_TASK_ACK,
          payload,
          (err: Error | null, result?: { ok: boolean }) => {
            resolve(!err && Boolean(result?.ok));
          },
        );
    });
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }
}
