/**
 * 打印桥 REST 客户端（设备凭证认证，非员工 JWT）。
 * 服务端任务表是唯一权威：补拉接口保证断网重连不丢单；回执走 ACK 状态机。
 */
import {
  API_VERSION,
  PRINT_API_PATHS,
  PRINT_DEVICE_AUTH_HEADERS,
  SUCCESS_CODE,
  printJobSchema,
  type AckPrintJobInput,
  type ApiResponse,
  type PrintHeartbeatInput,
  type PrintJob,
} from "@restaurant/shared";

export interface PrintBridgeApiOptions {
  baseUrl: string;
  deviceId: string;
  secret: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class PrintBridgeApi {
  private readonly baseUrl: string;
  private readonly deviceId: string;
  private readonly secret: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: PrintBridgeApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.deviceId = options.deviceId;
    this.secret = options.secret;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/${API_VERSION}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        [PRINT_DEVICE_AUTH_HEADERS.id]: this.deviceId,
        [PRINT_DEVICE_AUTH_HEADERS.secret]: this.secret,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    let envelope: Partial<ApiResponse<T>> | undefined;
    try {
      envelope = (await response.json()) as Partial<ApiResponse<T>>;
    } catch {
      envelope = undefined;
    }
    if (!response.ok || !envelope || envelope.code !== SUCCESS_CODE) {
      const message = envelope?.message || `打印桥请求失败（HTTP ${response.status}）`;
      throw new Error(message);
    }
    return envelope.data as T;
  }

  async heartbeat(input: PrintHeartbeatInput): Promise<void> {
    await this.request<null>("POST", PRINT_API_PATHS.heartbeat(this.deviceId), input);
  }

  /** 断线重连补拉：本店未确认任务（幂等键随行） */
  async pendingJobs(): Promise<PrintJob[]> {
    const data = await this.request<unknown>(
      "GET",
      `${PRINT_API_PATHS.pendingJobs}?deviceId=${encodeURIComponent(this.deviceId)}`,
    );
    const parsed = printJobSchema.array().safeParse(data);
    if (!parsed.success) throw new Error("补拉任务格式不合法");
    return parsed.data;
  }

  async ack(jobId: string, input: AckPrintJobInput): Promise<void> {
    await this.request<null>("POST", PRINT_API_PATHS.ack(jobId), input);
  }
}
