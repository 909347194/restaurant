/**
 * 打印桥 Socket.IO 客户端：设备凭证握手入 store:{storeId} 房间，
 * 接收服务端推送 print:job，并回 print:ack。推送只是加速，补拉接口保证不丢。
 */
import { io, type Socket } from "socket.io-client";
import { PRINT_SOCKET_EVENTS, printJobSchema, type PrintJob } from "@restaurant/shared";
import type { BridgeSocketState } from "@ipc/ipc";

export interface BridgeSocketOptions {
  serverUrl: string;
  deviceId: string;
  secret: string;
  onJob: (job: PrintJob) => void;
  onConnected: () => void;
  onStateChange: (state: BridgeSocketState) => void;
  onError: (message: string) => void;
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
      auth: {
        type: "print-bridge",
        deviceId: this.options.deviceId,
        secret: this.options.secret,
      },
    });
    this.socket = socket;

    socket.on("connect", () => {
      this.options.onStateChange("CONNECTED");
      this.options.onConnected();
    });

    socket.on("disconnect", () => {
      this.options.onStateChange("RECONNECTING");
    });

    socket.on("connect_error", (err: Error) => {
      this.options.onStateChange("RECONNECTING");
      this.options.onError(`打印桥连接失败：${err.message}`);
    });

    socket.on(PRINT_SOCKET_EVENTS.JOB, (raw: unknown) => {
      const parsed = printJobSchema.safeParse(raw);
      if (!parsed.success) {
        this.options.onError(`收到格式不合法的打印任务：${parsed.error.issues[0]?.message ?? ""}`);
        return;
      }
      this.options.onJob(parsed.data);
    });
  }

  /** 回执通道：Socket 回执仅加速服务端状态更新，HTTP ACK 仍是权威 */
  emitAck(jobId: string, status: "PRINTED" | "FAILED"): void {
    if (!this.socket?.connected) return;
    this.socket.emit(PRINT_SOCKET_EVENTS.ACK, { jobId, status });
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }
}
