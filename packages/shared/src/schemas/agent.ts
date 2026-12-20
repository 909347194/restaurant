import { z } from "zod";
import {
  AGENT_ACTOR_TYPES,
  AGENT_CONVERSATION_STATUSES,
  AGENT_MESSAGE_ROLES,
  AGENT_ROLES,
  AGENT_SSE_EVENTS,
  AGENT_UI_ACTIONS,
} from "../constants/agent.js";

/**
 * 发起对话请求：客户端只能传 sessionId + message，不能传角色/门店/权限。
 * sessionId 必须是 UUID——顾客会话落库时作为 agent_conversations 主键，
 * 内部会话虽不落库也统一用 UUID，前后端口径一致。
 */
export const agentChatSchema = z.object({
  sessionId: z.string().uuid("会话 ID 须为 UUID"),
  message: z.string().trim().min(1, "消息不能为空").max(2000, "消息最多 2000 字"),
});
export type AgentChatInput = z.infer<typeof agentChatSchema>;

/** 创建会话请求：可选标题；角色/门店/身份全部由服务端从上下文推导 */
export const agentCreateSessionSchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
});
export type AgentCreateSessionInput = z.infer<typeof agentCreateSessionSchema>;

/** 会话摘要（列表/详情对外契约） */
export const agentConversationSchema = z.object({
  id: z.string(),
  actorType: z.enum(AGENT_ACTOR_TYPES),
  agentRole: z.enum(AGENT_ROLES),
  storeId: z.string(),
  title: z.string().nullable(),
  status: z.enum(AGENT_CONVERSATION_STATUSES),
  messageCount: z.number().int(),
  accountId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AgentConversation = z.infer<typeof agentConversationSchema>;

/** 消息明细对外契约 */
export const agentMessageSchema = z.object({
  id: z.string(),
  seq: z.number().int(),
  role: z.enum(AGENT_MESSAGE_ROLES),
  content: z.unknown(),
  toolName: z.string().nullable(),
  createdAt: z.string(),
});
export type AgentMessageView = z.infer<typeof agentMessageSchema>;

/** 会话详情（含消息） */
export const agentConversationDetailSchema = agentConversationSchema.extend({
  messages: z.array(agentMessageSchema),
});
export type AgentConversationDetail = z.infer<typeof agentConversationDetailSchema>;

/** 会话详情路径参数：会话 ID 须为 UUID（落库主键），非法值在 controller 层拦为 400 */
export const agentSessionIdParamSchema = z.object({
  id: z.string().uuid("会话 ID 须为 UUID"),
});
export type AgentSessionIdParam = z.infer<typeof agentSessionIdParamSchema>;

/** 会话列表查询：顾客按 guestId 归属，服务端强制过滤，不接收 guestId 参数 */
export const agentListSessionsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type AgentListSessionsQuery = z.infer<typeof agentListSessionsSchema>;

/** UI Action（工具结果里的结构化展示指令） */
export const agentUiActionSchema = z.object({
  type: z.enum(AGENT_UI_ACTIONS),
  payload: z.record(z.unknown()),
});
export type AgentUiAction = z.infer<typeof agentUiActionSchema>;

/** 对话结果（非流式返回） */
export const agentChatResultSchema = z.object({
  sessionId: z.string(),
  agentRole: z.enum(AGENT_ROLES),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() }).passthrough()),
  uiActions: z.array(agentUiActionSchema).optional(),
  usage: z
    .object({
      inputTokens: z.number().int().optional(),
      outputTokens: z.number().int().optional(),
    })
    .optional(),
});
export type AgentChatResult = z.infer<typeof agentChatResultSchema>;

/** SSE 事件信封（占位，实际事件体由各事件类型定义） */
export const agentSseEventSchema = z.object({
  type: z.enum(AGENT_SSE_EVENTS),
  data: z.unknown(),
});
export type AgentSseEventEnvelope = z.infer<typeof agentSseEventSchema>;
