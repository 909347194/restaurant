/**
 * 桌面端打印客户端模拟器（模拟 Electron 主进程，非生产代码）。
 *
 * 用途：在没有真实 desktop 应用的情况下，用真实 Socket.IO 通道验证打印链路，
 * 尤其是「结果未知」的处理。对应《打印任务管理技术方案》的三层确认语义：
 *   L1 = 云端下发的数据到达桌面端（收到 dispatch 事件）；
 *   L2 = 数据成功交给本地打印驱动（开始 print 调用）；
 *   L3 = 打印机真正出纸（拿到出纸回执）。
 * 只有 L3 能把任务推进到 PRINTED；L2 达成但拿不到 L3 只能报 UNKNOWN_AFTER_SEND，
 * 且桌面端按 taskNo 本地去重——重连补发不会重复打印已处理任务。
 *
 * 该模块被 `test/print-desktop-sim.test.ts` 与 `scripts/desktop-print-sim.ts` 共用。
 */
import { io as clientIo, type Socket as ClientSocket } from "socket.io-client";
import request from "supertest";
import {
  PRINT_ACK_RESULT,
  PRINT_TASK_STATUS,
  SOCKET_CLIENT_EVENTS,
  SOCKET_EVENTS,
  type PrintDispatchPayload,
} from "@restaurant/shared";

/** 桌面端对一张任务的处理结论：决定向云端回执什么。 */
export type PrintOutcome =
  | typeof PRINT_ACK_RESULT.PRINTED
  | typeof PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND
  | typeof PRINT_ACK_RESULT.FAILED_BEFORE_PRINT;

export interface AgentLog {
  level: "info" | "warn" | "ok";
  text: string;
}

export interface DesktopPrintAgentOptions {
  url: string;
  token: string;
  clientId: string;
  storeId: string;
  /** 本机可处理的打印机编码（注册时上报，供服务端精确路由；与真实桌面端一致） */
  printerCodes?: string[];
  /** 每张任务如何处理；默认全部按「已出纸」回执。 */
  decide?: (payload: PrintDispatchPayload, seq: number) => PrintOutcome;
  /** 处理完成后回调（供场景断言/日志）。 */
  onHandled?: (payload: PrintDispatchPayload, outcome: PrintOutcome) => void;
  silent?: boolean;
}

/**
 * 桌面端打印代理：连接鉴权 → 注册 → 收下发 → 三层确认判定 → 回执。
 * 用 Set<taskNo> 模拟 Electron 本地去重，重复下发的任务不会二次"出纸"。
 */
export class DesktopPrintAgent {
  readonly logs: AgentLog[] = [];
  readonly received: PrintDispatchPayload[] = [];
  readonly handled: Array<{ payload: PrintDispatchPayload; outcome: PrintOutcome }> = [];
  private readonly seen = new Set<string>();
  private readonly outcomeByTask = new Map<string, PrintOutcome>();
  private socket: ClientSocket | null = null;
  private readonly silent: boolean;

  constructor(private readonly opts: DesktopPrintAgentOptions) {
    this.silent = opts.silent ?? false;
  }

  private log(level: AgentLog["level"], text: string): void {
    const entry = { level, text };
    this.logs.push(entry);
    if (!this.silent) {
      const tag = level === "ok" ? "✓" : level === "warn" ? "!" : "·";
      console.log(`  [desktop] ${tag} ${text}`);
    }
  }

  /** 连接云端：复用 HTTP 同一套 JWT，握手鉴权 + 进连自动入本店 Room。 */
  async connect(): Promise<void> {
    this.log("info", `连接云端 Socket.IO（clientId=${this.opts.clientId}）…`);
    await new Promise<void>((resolve, reject) => {
      const s = clientIo(this.opts.url, {
        transports: ["websocket"],
        auth: { token: `Bearer ${this.opts.token}` },
        reconnection: false,
      });
      s.once(SOCKET_EVENTS.READY, () => {
        this.socket = s;
        this.log("ok", "L0 鉴权通过，收到 socket:ready");
        resolve();
      });
      s.on("connect_error", (err) => reject(err));
    });
    this.bindDispatch();
  }

  /** 绑定下发监听：按 L1→L2→L3 顺序模拟，并回执。 */
  private bindDispatch(): void {
    this.socket?.on(SOCKET_EVENTS.PRINT_TASK_DISPATCH, (payload: PrintDispatchPayload) => {
      this.received.push(payload);
      this.log("info", `L1 收到下发 ${payload.taskNo}（${payload.attempt} 次）· 模板 ${payload.templateId}`);

      // 本地去重：同一 taskNo 已处理则直接丢弃，绝不重复出纸
      if (this.seen.has(payload.taskNo)) {
        this.log("warn", `${payload.taskNo} 已在本机处理过，丢弃重复下发（本地幂等）`);
        return;
      }
      this.seen.add(payload.taskNo);

      const seq = this.handled.length;
      const outcome = this.opts.decide?.(payload, seq) ?? PRINT_ACK_RESULT.PRINTED;
      this.outcomeByTask.set(payload.taskNo, outcome);
      this.log("info", `L2 数据交给本地驱动（${payload.kind} / ${payload.printerCode}）`);

      if (outcome === PRINT_ACK_RESULT.FAILED_BEFORE_PRINT) {
        this.log("warn", `${payload.taskNo} L2 之前失败（离线/缺纸），可安全重试`);
      } else if (outcome === PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND) {
        // 关键场景：数据已发出，但拿不到出纸回执——不能假定成功，也不能当失败重试
        this.log("warn", `${payload.taskNo} L2 已发出，但 L3 无出纸回执 → 标记「结果未知」，禁止本机重试`);
      } else {
        this.log("ok", `L3 拿到出纸回执 ${payload.taskNo}，确认已打印`);
      }

      this.handled.push({ payload, outcome });
      this.opts.onHandled?.(payload, outcome);
      this.socket?.emit(SOCKET_CLIENT_EVENTS.PRINT_TASK_ACK, {
        taskNo: payload.taskNo,
        result: outcome,
        reason:
          outcome === PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND
            ? "桌面端发出数据后未收到出纸回执"
            : undefined,
      });
    });
  }

  /** 注册客户端：重连补发只拿 PENDING，返回补发条数。 */
  async register(): Promise<{ ok: boolean; dispatched: number }> {
    this.log("info", "注册打印客户端，拉取本店 PENDING 任务（重连补发）…");
    const result = await new Promise<{ ok: boolean; dispatched: number }>((resolve) => {
      this.socket?.emit(
        SOCKET_CLIENT_EVENTS.REGISTER_PRINT_CLIENT,
        {
          clientId: this.opts.clientId,
          storeId: this.opts.storeId,
          printerCodes: this.opts.printerCodes ?? [],
        },
        resolve,
      );
    });
    this.log(result.ok ? "ok" : "warn", `注册完成：补发 ${result.dispatched} 条 PENDING 任务`);
    return result;
  }

  /** 断开连接（重连补发/重注册场景用）。 */
  async disconnect(): Promise<void> {
    this.socket?.disconnect();
    this.socket = null;
  }
}

export interface ScenarioContext {
  /** supertest 的 app（用于管理端 HTTP 调用） */
  app: Parameters<typeof request>[0];
  port: number;
  superToken: string;
  clientToken: string;
  storeId: string;
  printerId: string;
  /** 该打印机的编码（真实桌面端注册时上报，供服务端精确路由）；不传则走兼容路径 */
  printerCode?: string;
  clientId: string;
  silent?: boolean;
}

export interface ScenarioResult {
  /** 首轮因「结果未知」转 UNKNOWN 的任务 */
  unknownTask: any;
  /** 补打生成的新任务号（与旧任务不同） */
  reprintTask: any;
  /** 重连补发是否错误地重新下发了旧 UNKNOWN 任务 */
  redeliveredOldTask: boolean;
  logs: AgentLog[];
}

/**
 * 完整「结果未知」场景：
 *  1. 建一张 PENDING 任务（无在线客户端）；
 *  2. 桌面端连接 + 注册 → 补发该任务 → 模拟 L2 已发、L3 无回执 → 回执 UNKNOWN；
 *  3. 服务端任务转 UNKNOWN；
 *  4. 桌面端断开重连 + 重新注册 → 验证旧 UNKNOWN 任务不再被补发（禁止自动重试）；
 *  5. 管理端补打 → 新 taskNo（attempt+1、root 链）→ 在线客户端实时下发；
 *  6. 桌面端这次 L3 出纸成功 → 回执 PRINTED → 新任务已打印。
 */
export async function runUnknownAfterSendScenario(ctx: ScenarioContext): Promise<ScenarioResult> {
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const silent = ctx.silent ?? false;
  const log = (text: string) => {
    if (!silent) console.log(`\n[scenario] ${text}`);
  };

  log("阶段 1：管理端建立一张结账单打印任务（此时无在线桌面端，保持 PENDING）");
  const created = await request(ctx.app)
    .post("/api/v1/print/tasks")
    .set(auth(ctx.superToken))
    .send({
      storeId: ctx.storeId,
      printerId: ctx.printerId,
      bizType: "RECEIPT",
      bizNo: `SIM-${Date.now()}`,
      templateId: "receipt-default",
      payload: { amount: 88, table: "A08" },
    });
  if (created.status !== 201) throw new Error(`建任务失败 ${created.status}: ${JSON.stringify(created.body)}`);
  const firstTask = created.body.data;
  if (firstTask.status !== PRINT_TASK_STATUS.PENDING) throw new Error("新任务应为 PENDING");

  log("阶段 2：桌面端连接并注册；首张任务模拟「发出后无出纸回执」");
  const agent = new DesktopPrintAgent({
    url: `http://127.0.0.1:${ctx.port}`,
    token: ctx.clientToken,
    clientId: ctx.clientId,
    storeId: ctx.storeId,
    printerCodes: ctx.printerCode ? [ctx.printerCode] : undefined,
    decide: (_p, seq) => (seq === 0 ? PRINT_ACK_RESULT.UNKNOWN_AFTER_SEND : PRINT_ACK_RESULT.PRINTED),
    silent,
  });
  await agent.connect();
  const reg = await agent.register();
  if (!reg.ok) throw new Error("桌面端注册失败");

  // 等待服务端把回执落到状态机
  await waitUntil(async () => {
    const res = await request(ctx.app).get(`/api/v1/print/tasks/${firstTask.id}`).set(auth(ctx.superToken));
    return res.body.data?.status === PRINT_TASK_STATUS.UNKNOWN;
  });

  const unknownDetail = await request(ctx.app)
    .get(`/api/v1/print/tasks/${firstTask.id}`)
    .set(auth(ctx.superToken));
  const unknownTask = unknownDetail.body.data;
  log(`阶段 3：服务端已将该任务标记为 ${unknownTask.status}（禁止自动重试，待人工确认）`);

  log("阶段 4：桌面端断开重连并重新注册——旧 UNKNOWN 任务不应被再次下发");
  await agent.disconnect();
  const agent2 = new DesktopPrintAgent({
    url: `http://127.0.0.1:${ctx.port}`,
    token: ctx.clientToken,
    clientId: ctx.clientId,
    storeId: ctx.storeId,
    printerCodes: ctx.printerCode ? [ctx.printerCode] : undefined,
    decide: () => PRINT_ACK_RESULT.PRINTED,
    silent,
  });
  await agent2.connect();
  await agent2.register();
  await delay(200);
  const redelivered = agent2.received.some((p) => p.taskNo === firstTask.taskNo);
  if (redelivered) throw new Error("重连补发错误地下发了 UNKNOWN 任务");
  log("重连补发只拿到 PENDING，旧 UNKNOWN 任务未被重复下发 ✓");

  log("阶段 5：管理端对结果未知任务发起补打（生成新任务号）");
  const reprint = await request(ctx.app)
    .post(`/api/v1/print/tasks/${firstTask.id}/reprint`)
    .set(auth(ctx.superToken))
    .send({ note: "桌面端无出纸回执，主管确认补打" });
  if (reprint.status !== 200) throw new Error(`补打失败 ${reprint.status}: ${JSON.stringify(reprint.body)}`);
  const reprinted = reprint.body.data;
  if (reprinted.taskNo === firstTask.taskNo) throw new Error("补打必须生成新 taskNo");

  await waitUntil(async () => {
    const res = await request(ctx.app).get(`/api/v1/print/tasks/${reprinted.id}`).set(auth(ctx.superToken));
    return res.body.data?.status === PRINT_TASK_STATUS.PRINTED;
  });
  const reprintedDetail = await request(ctx.app)
    .get(`/api/v1/print/tasks/${reprinted.id}`)
    .set(auth(ctx.superToken));
  log(`阶段 6：新任务 ${reprinted.taskNo} 实时下发到在线桌面端，L3 出纸回执成功 → ${reprintedDetail.body.data.status}`);

  await agent2.disconnect();
  return {
    unknownTask,
    reprintTask: reprintedDetail.body.data,
    redeliveredOldTask: redelivered,
    logs: [...agent.logs, ...agent2.logs],
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 轮询等待条件成立（模拟真实世界里状态机异步落库）。 */
async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await delay(60);
  }
  throw new Error("等待条件超时");
}
