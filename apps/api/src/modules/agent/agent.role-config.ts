/**
 * Agent 角色配置注册表：上下文（上下文策略）与能力（工具集）都由角色决定。
 * 提示词不在这里——由 agent.prompt.ts 的固定模板按角色 + 实际工具集动态生成，
 * 避免"提示词声明的能力"与"实际注入的工具"漂移。
 * 新增角色只加一条配置，不改主循环；未知角色 fail-close。
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  AGENT_CONTEXT_DEFAULTS,
  ROLE_CODES,
  type AgentRole,
  type RoleCode,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { ERROR_CODES } from "@restaurant/shared";
import { createToolsForRole } from "./agent.tools.js";

export interface AgentContextPolicy {
  /** 顾客会话落库，内部人员不落库 */
  persist: boolean;
  /** 发给模型的最近消息条数 */
  windowSize: number;
  /** 内存保留条数 */
  memorySize: number;
}

/**
 * 角色配置：上下文策略与能力（工具集）由角色决定。
 * 提示词由 agent.prompt.ts 按角色 + 工具集动态生成，不在本表持有静态字符串。
 * 数据范围不在本表声明——它由「角色裁剪出的工具集 + 工具内部 service 层的
 * resolveStoreScope()/requireGuestContext()」逐次鉴权保证，这才是唯一权威边界
 * （见设计文档 §7）。一期单模型，不做 fast/strong 分级，避免接线却从不兑现的死字段。
 */
export interface AgentRoleConfig {
  toolsFactory: (role: AgentRole) => AgentTool[];
  contextPolicy: AgentContextPolicy;
}

const policy = (persist: boolean, size = AGENT_CONTEXT_DEFAULTS.WINDOW_SIZE): AgentContextPolicy => ({
  persist,
  windowSize: size,
  memorySize: Math.max(size, AGENT_CONTEXT_DEFAULTS.MEMORY_SIZE),
});

export const AGENT_ROLE_CONFIGS: Record<AgentRole, AgentRoleConfig> = {
  customer: {
    toolsFactory: createToolsForRole,
    contextPolicy: policy(true, 50),
  },
  staff: {
    toolsFactory: createToolsForRole,
    contextPolicy: policy(false, 50),
  },
  finance: {
    toolsFactory: createToolsForRole,
    contextPolicy: policy(false, 50),
  },
  super_admin: {
    toolsFactory: createToolsForRole,
    contextPolicy: policy(false, 50),
  },
};

/**
 * 从服务端身份推导 Agent 角色——客户端只能传 sessionId/message，不能自称角色。
 * 优先级固定：超管 > 财务 > 门店职能线；顾客恒为 customer；未知/无角色 fail-close。
 */
export function resolveAgentRole(): AgentRole {
  const ctx = getContext();
  if (ctx.identityType === "customer") return "customer";
  const roles = (ctx.roles ?? []) as RoleCode[];
  if (roles.includes(ROLE_CODES.SUPER_ADMIN)) return "super_admin";
  if (roles.includes(ROLE_CODES.FINANCE)) return "finance";
  if (roles.length > 0) return "staff";
  throw new BusinessError(ERROR_CODES.FORBIDDEN, "当前身份不可使用智能助手", 403);
}

export function getRoleConfig(role: AgentRole): AgentRoleConfig {
  const config = AGENT_ROLE_CONFIGS[role];
  if (!config) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "未知的助手角色", 403);
  }
  return config;
}
