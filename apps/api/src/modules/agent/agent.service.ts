/**
 * Agent 服务：编排角色解析 → 上下文组装（落库/内存）→ 工具执行 → 落库/窗口裁剪 → 结果。
 *
 * 关键设计：
 * - 顾客：历史从库加载（最近 windowSize 条），本轮消息落库；
 * - 内部人员：历史只在内存 Agent 实例，每轮截到 memorySize，绝不落库；
 * - 上下文窗口用 pi 的 transformContext 钩子裁剪，发给模型前只留最近 windowSize 条；
 * - 同会话串行化（SessionRegistry.enqueue），避免并发写乱序；
 * - 事件经 agent.subscribe 统一分发：文本增量、工具事件、UI Action；
 * - 模型/流可注入，测试环境注入 fake，不真实调用 API。
 */
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Api, Message, Model, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  AGENT_ROLE_LABELS,
  AGENT_UI_ACTIONS,
  type AgentChatResult,
  type AgentRole,
  type AgentUiAction,
  type AgentUiActionType,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { ERROR_CODES } from "@restaurant/shared";
import { buildGetApiKey, buildModel, type AgentModelConfig } from "./agent.model.js";
import { buildSystemPrompt } from "./agent.prompt.js";
import { getRoleConfig, resolveAgentRole } from "./agent.role-config.js";
import { SessionRegistry } from "./agent.session.js";
import type { AgentFactory, AgentLike } from "./agent.types.js";
import * as repo from "./agent.repo.js";

export interface AgentServiceOptions {
  modelConfig: AgentModelConfig;
  /** 测试注入：直接给模型实例 */
  model?: Model<Api>;
  /** 测试注入：自定义流函数 */
  streamFn?: StreamFn;
  /** 测试注入：自定义 Agent 工厂，跳过真实 LLM 调用 */
  agentFactory?: AgentFactory;
}

export interface ChatCallbacks {
  onDelta?: (text: string) => void;
  onToolEvent?: (event: { type: string; toolName: string; [key: string]: unknown }) => void;
}

/** AgentMessage 是含自定义消息（bashExecution / custom / 摘要）的联合类型，只保留可落库的 LLM 消息 */
function isChatMessage(msg: AgentMessage): msg is Message {
  return msg.role === "user" || msg.role === "assistant" || msg.role === "toolResult";
}

/** 精简消息用于持久化：剥离 toolResult 的大 details，只保留 _uiAction */
function toPersistable(messages: AgentMessage[]): Message[] {
  return messages.filter(isChatMessage).map((msg) => {
    if (msg.role === "toolResult") {
      const details = (msg as ToolResultMessage).details as Record<string, unknown> | undefined;
      const uiAction = details?._uiAction;
      const { details: _omit, ...rest } = msg as ToolResultMessage & { details?: Record<string, unknown> };
      return { ...rest, ...(uiAction ? { details: { _uiAction: uiAction } } : {}) } as Message;
    }
    return msg;
  });
}

/** 从落库的完整消息对象里提取正文；兼容早期只存裸正文的历史数据 */
function messageBody(stored: unknown): unknown {
  if (stored && typeof stored === "object" && "content" in stored && "role" in stored) {
    return (stored as { content: unknown }).content;
  }
  return stored;
}

/** 从 agent_end 事件捕获 UI Action（toolResult 不在 state.messages 里，只能从事件取） */
function captureUiActions(event: AgentEvent): AgentUiAction[] {
  if (event.type !== "agent_end") return [];
  const actions: AgentUiAction[] = [];
  for (const msg of event.messages) {
    if (msg.role !== "toolResult") continue;
    const details = (msg as unknown as { details?: Record<string, unknown> }).details;
    const raw = details?._uiAction as { type?: string; payload?: Record<string, unknown> } | undefined;
    // 服务端白名单校验：只放行契约枚举内的 type，不信任工具/模型自报的 type。
    if (raw?.type && raw.payload && (AGENT_UI_ACTIONS as readonly string[]).includes(raw.type)) {
      actions.push({ type: raw.type as AgentUiActionType, payload: raw.payload });
    }
  }
  return actions;
}

/** 默认工厂：用真实 pi Agent 构造，注入 getApiKey / streamFn / 上下文裁剪钩子 */
function createPiAgent(input: {
  sessionId: string;
  systemPrompt: string;
  tools: AgentTool[];
  model: Model<Api>;
  history: AgentMessage[];
  windowSize: number;
  getApiKey: (provider: string) => string | undefined;
  streamFn?: StreamFn;
}): AgentLike {
  return new Agent({
    sessionId: input.sessionId,
    initialState: {
      systemPrompt: input.systemPrompt,
      model: input.model,
      tools: input.tools,
      thinkingLevel: "off",
      messages: input.history,
    },
    getApiKey: input.getApiKey,
    ...(input.streamFn ? { streamFn: input.streamFn } : {}),
    toolExecution: "parallel",
    // 发给模型前只保留最近 windowSize 条消息——上下文窗口裁剪的落点
    transformContext: async (messages) => messages.slice(-input.windowSize),
    // 过滤自定义消息（bashExecution / custom / 摘要），只发 LLM 可识别的三类消息
    convertToLlm: (messages) => messages.filter(isChatMessage),
  });
}

export class AgentService {
  private readonly registry = new SessionRegistry();
  private readonly model: Model<Api>;
  private readonly agentFactory: AgentFactory;

  constructor(options: AgentServiceOptions) {
    this.model = options.model ?? buildModel(options.modelConfig);
    this.agentFactory =
      options.agentFactory ??
      ((input) =>
        createPiAgent({ ...input, getApiKey: buildGetApiKey(options.modelConfig), streamFn: options.streamFn }));
  }

  /** ownerKey：顾客用 guestId，员工用 userId（来自 ALS，服务端推导） */
  private ownerKey(role: AgentRole): string {
    const ctx = getContext();
    if (role === "customer") {
      if (!ctx.guestId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
      return `guest:${ctx.guestId}`;
    }
    if (!ctx.userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
    return `user:${ctx.userId}`;
  }

  /** 确保会话存在；顾客落库，内部只登记内存元数据 */
  private async ensureSession(
    sessionId: string,
    role: AgentRole,
  ): Promise<{ ownerKey: string; conversationId: string; role: AgentRole }> {
    const ownerKey = this.ownerKey(role);
    const config = getRoleConfig(role);

    if (config.contextPolicy.persist) {
      const ctx = getContext();
      if (!ctx.guestId || !ctx.storeId) {
        throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
      }
      const existing = await repo.findConversationById(sessionId, ctx.guestId);
      if (existing) return { ownerKey, conversationId: existing.id, role };
      // 幂等创建：并发同 sessionId 只有一个 insert 成功，其余拿到 null 后重新读取。
      const created = await repo.createConversationIfAbsent({
        id: sessionId,
        guestId: ctx.guestId,
        storeId: ctx.storeId,
        agentRole: role,
        title: null,
      });
      if (created) return { ownerKey, conversationId: created.id, role };
      const raced = await repo.findConversationById(sessionId, ctx.guestId);
      if (raced) return { ownerKey, conversationId: raced.id, role };
      throw new BusinessError(ERROR_CODES.INTERNAL_ERROR, "会话创建失败", 500);
    }
    // 内部人员不落库：会话仅以内存 Agent 实例存在
    return { ownerKey, conversationId: sessionId, role };
  }

  /** 创建 Agent：历史消息 + 角色工具集 + 动态提示词；生产用真 pi Agent，测试可注入 fake */
  private createAgent(sessionId: string, role: AgentRole, history: AgentMessage[]): AgentLike {
    const config = getRoleConfig(role);
    const tools = config.toolsFactory(role);
    return this.agentFactory({
      sessionId,
      // 提示词按角色 + 实际工具集动态生成，能力清单与注入工具同源，永不漂移
      systemPrompt: buildSystemPrompt(role, tools),
      tools,
      model: this.model,
      history,
      windowSize: config.contextPolicy.windowSize,
    });
  }

  /** 加载历史：顾客从库，内部从内存 Agent */
  private async loadHistory(
    sessionId: string,
    role: AgentRole,
    ownerKey: string,
  ): Promise<AgentMessage[]> {
    const cached = this.registry.get(ownerKey, sessionId);
    if (cached) return cached.agent.state.messages;
    const config = getRoleConfig(role);
    if (!config.contextPolicy.persist) return [];
    const rows = await repo.listMessages(sessionId, config.contextPolicy.windowSize);
    // 落库存的是完整精简消息（见 persistCustomerTurn），这里反序列化即可无损重建；
    // 兼容历史脏数据：若缺 role 则跳过，避免把正文数组当消息喂给 pi。
    return rows
      .map((r) => r.content as AgentMessage)
      .filter((m) => m && typeof m === "object" && (m.role === "user" || m.role === "assistant" || m.role === "toolResult"));
  }

  /**
   * 对话：同一会话串行执行。
   */
  async chat(input: { sessionId: string; message: string } & ChatCallbacks): Promise<AgentChatResult> {
    const role = resolveAgentRole();
    const session = await this.ensureSession(input.sessionId, role);
    const ownerKey = session.ownerKey;

    return this.registry.enqueue(ownerKey, input.sessionId, async () => {
      const config = getRoleConfig(role);
      const history = await this.loadHistory(input.sessionId, role, ownerKey);
      const agent = this.createAgent(input.sessionId, role, history);

      const captured: AgentUiAction[] = [];
      const unsubscribe = agent.subscribe((event: AgentEvent) => {
        for (const action of captureUiActions(event)) captured.push(action);
        if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          input.onDelta?.(event.assistantMessageEvent.delta ?? "");
        } else if (event.type === "tool_execution_start") {
          input.onToolEvent?.({ type: "tool_start", toolName: event.toolName, toolCallId: event.toolCallId });
        } else if (event.type === "tool_execution_end") {
          input.onToolEvent?.({ type: "tool_end", toolName: event.toolName, toolCallId: event.toolCallId, isError: event.isError });
        }
      });

      const beforeCount = agent.state.messages.length;
      try {
        await agent.prompt(input.message);
        const messages = agent.state.messages.slice(beforeCount);
        const result: AgentChatResult = {
          sessionId: input.sessionId,
          agentRole: role,
          messages: messages.filter(isChatMessage).map((m) => ({ role: m.role, content: m.content })) as AgentChatResult["messages"],
          ...(captured.length ? { uiActions: captured } : {}),
        };

        if (config.contextPolicy.persist) {
          await this.persistCustomerTurn(session.conversationId, messages);
        } else {
          // 内部：只保留最近 memorySize 条在内存，绝不落库
          agent.state.messages = toPersistable(agent.state.messages).slice(-config.contextPolicy.memorySize);
          this.registry.set(ownerKey, input.sessionId, {
            agent,
            ownerKey,
            role,
            lastActiveAt: Date.now(),
          });
        }
        return result;
      } finally {
        unsubscribe();
      }
    });
  }

  private async persistCustomerTurn(conversationId: string, messages: AgentMessage[]): Promise<void> {
    const current = await repo.listMessages(conversationId);
    const startSeq = current.length;
    const persistable = toPersistable(messages);
    if (persistable.length === 0) return;
    await repo.appendMessages({
      conversationId,
      startSeq,
      messages: persistable.map((m) => ({
        role: m.role,
        // 存完整精简消息而非裸正文：loadHistory 直接反序列化即可无损重建 AgentMessage，
        // 否则 pi 拿到的是无 role 的正文数组，多轮对话上下文会畸形。
        content: m,
        toolName: m.role === "toolResult" ? ((m as ToolResultMessage).toolName ?? null) : null,
      })),
    });
  }

  /** 列出顾客会话（强制 guestId 归属）；内部人员会话不落库，返回空 */
  async listSessions(page: number, pageSize: number) {
    const role = resolveAgentRole();
    if (role !== "customer") return { list: [], total: 0 };
    const ctx = getContext();
    if (!ctx.guestId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
    const [rows, total] = await Promise.all([
      repo.listConversationsByGuest(ctx.guestId, pageSize, (page - 1) * pageSize),
      repo.countConversationsByGuest(ctx.guestId),
    ]);
    return {
      list: rows.map((r) => ({
        id: r.id,
        actorType: r.actorType,
        agentRole: r.agentRole,
        storeId: r.storeId,
        title: r.title,
        status: r.status,
        messageCount: r.messageCount,
        accountId: r.accountId,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      total,
    };
  }

  /** 获取会话详情（顾客按 guestId 越权校验） */
  async getSession(sessionId: string) {
    const role = resolveAgentRole();
    if (role !== "customer") {
      throw new BusinessError(ERROR_CODES.FORBIDDEN, "内部会话不提供历史查询", 403);
    }
    const ctx = getContext();
    if (!ctx.guestId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
    const conv = await repo.findConversationById(sessionId, ctx.guestId);
    if (!conv) throw new BusinessError(ERROR_CODES.NOT_FOUND, "会话不存在", 404);
    const messages = await repo.listMessages(sessionId);
    return {
      id: conv.id,
      actorType: conv.actorType,
      agentRole: conv.agentRole,
      storeId: conv.storeId,
      title: conv.title,
      status: conv.status,
      messageCount: conv.messageCount,
      accountId: conv.accountId,
      createdAt: conv.createdAt.toISOString(),
      updatedAt: conv.updatedAt.toISOString(),
      messages: messages.map((m) => ({
        id: m.id,
        seq: m.seq,
        role: m.role,
        content: messageBody(m.content),
        toolName: m.toolName,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  currentRoleInfo(): { role: AgentRole; label: string } {
    const role = resolveAgentRole();
    return { role, label: AGENT_ROLE_LABELS[role] };
  }
}
