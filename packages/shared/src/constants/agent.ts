/**
 * Agent 常量：角色、参与者类型、SSE 事件、UI Action 白名单、上下文窗口。
 * 前后端唯一来源——Agent 角色、事件类型、UI Action 枚举都在此定义，杜绝漂移。
 */

/** Agent 角色（视角角色，区别于业务 RBAC 角色码；由服务端从身份推导，客户端不可指定） */
export const AGENT_ROLES = ["customer", "staff", "finance", "super_admin"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const AGENT_ROLE_LABELS: Record<AgentRole, string> = {
  customer: "顾客助手",
  staff: "门店岗位助手",
  finance: "财务助手",
  super_admin: "经营分析助手",
};

/** 参与者类型：CUSTOMER 会话落库，EMPLOYEE 仅内存 */
export const AGENT_ACTOR_TYPES = ["CUSTOMER", "EMPLOYEE"] as const;
export type AgentActorType = (typeof AGENT_ACTOR_TYPES)[number];

/** 会话状态 */
export const AGENT_CONVERSATION_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export type AgentConversationStatus = (typeof AGENT_CONVERSATION_STATUSES)[number];

/** 消息角色（对齐 pi AgentMessage 的可持久化子集） */
export const AGENT_MESSAGE_ROLES = ["user", "assistant", "toolResult"] as const;
export type AgentMessageRole = (typeof AGENT_MESSAGE_ROLES)[number];

/** SSE 事件类型 */
export const AGENT_SSE_EVENTS = [
  "text_delta",
  "tool_call",
  "tool_result",
  "ui_action",
  "done",
  "error",
] as const;
export type AgentSseEvent = (typeof AGENT_SSE_EVENTS)[number];

/** UI Action 白名单：只有这些 type 允许随工具结果下发，前端只渲染固定组件 */
export const AGENT_UI_ACTIONS = [
  "showDishCards",
  "showDishDetail",
  "showCombo",
  "showMetricCards",
  "showTrendChart",
  "showStoreComparison",
] as const;
export type AgentUiActionType = (typeof AGENT_UI_ACTIONS)[number];

/** 上下文窗口默认值（消息条数） */
export const AGENT_CONTEXT_DEFAULTS = {
  /** 发给模型的最近消息条数 */
  WINDOW_SIZE: 50,
  /** 内存保留条数（内部人员），须 >= WINDOW_SIZE */
  MEMORY_SIZE: 50,
  /** 内存会话最大数量（LRU 淘汰） */
  MAX_SESSIONS: 100,
} as const;
