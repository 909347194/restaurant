/**
 * Agent 角色配置注册表：上下文（数据范围 + 上下文策略）与能力（工具集）都由角色决定。
 * 借鉴 TutorAgent 的 RoleConfig = systemPrompt + toolsFactory，本项目扩展数据范围与上下文策略。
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
import { resolveStoreScope, type StoreScope } from "../store/store.scope.js";
import { createToolsForRole } from "./agent.tools.js";

export interface AgentContextPolicy {
  /** 顾客会话落库，内部人员不落库 */
  persist: boolean;
  /** 发给模型的最近消息条数 */
  windowSize: number;
  /** 内存保留条数 */
  memorySize: number;
}

export interface AgentRoleConfig {
  systemPrompt: string;
  toolsFactory: (role: AgentRole) => AgentTool[];
  /** 解析数据范围：顾客用令牌单店，员工用组织范围 */
  resolveScope: () => Promise<StoreScope>;
  contextPolicy: AgentContextPolicy;
  modelTier: "fast" | "strong";
}

const CUSTOMER_PROMPT = `你是餐厅的顾客点餐助手。只回答当前门店公开菜品信息：口味、价格、份量、过敏原提示、可售状态与搭配建议。
硬性规则：只推荐当前门店在售、未售罄的菜品；价格与可售状态以工具返回为准，不得编造；内部成本、毛利、库存数据绝不可提及。
先解决顾客问题，再在有帮助时自然推荐。信息不确定时明确说明并引导顾客询问店员。不替顾客下单、不承诺折扣。`;

const STAFF_PROMPT = `你是门店岗位助手。基于当前岗位授权的数据回答：本店销售概览、在售菜品与沽空状态、流程指引。
硬性规则：只使用工具返回的授权范围内数据；不得越店查询；成本、毛利、薪酬等敏感字段不在你的可用数据中，也不要推测。
区分事实与建议；数据不足时明确说明。`;

const FINANCE_PROMPT = `你是财务经营助手。基于授权门店的销售报表做只读分析：门店对比、销售趋势、净销售额。
硬性规则：所有指标口径复用后台报表，不自行定义或计算；回答注明时间范围与门店范围；区分事实与推测。
不执行任何写操作，不编造数据。`;

const SUPER_ADMIN_PROMPT = `你是经营分析助手。基于全部门店数据做只读经营分析：门店对比、趋势、异常摘要。
硬性规则：指标口径复用后台报表；先汇总后下钻，避免无必要暴露个人级数据；区分事实与推测，相关性不等于因果。
数据不足时回答"不足以判断"，不虚构数字。不执行任何写操作。`;

/** 顾客数据范围：强制令牌绑定的单店，不读 ALS 的 roles，也不接受客户端参数 */
async function customerScope(): Promise<StoreScope> {
  const ctx = getContext();
  if (ctx.identityType !== "customer" || !ctx.storeId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "请重新扫码进入", 401);
  }
  return {
    storeIds: [ctx.storeId],
    anchor: null,
    crossStore: false,
    dataScopeWritable: false,
  };
}

/** 员工/财务/超管数据范围：统一复用现有组织范围解析 */
async function employeeScope(): Promise<StoreScope> {
  return resolveStoreScope();
}

const policy = (persist: boolean, size = AGENT_CONTEXT_DEFAULTS.WINDOW_SIZE): AgentContextPolicy => ({
  persist,
  windowSize: size,
  memorySize: Math.max(size, AGENT_CONTEXT_DEFAULTS.MEMORY_SIZE),
});

export const AGENT_ROLE_CONFIGS: Record<AgentRole, AgentRoleConfig> = {
  customer: {
    systemPrompt: CUSTOMER_PROMPT,
    toolsFactory: createToolsForRole,
    resolveScope: customerScope,
    contextPolicy: policy(true, 50),
    modelTier: "fast",
  },
  staff: {
    systemPrompt: STAFF_PROMPT,
    toolsFactory: createToolsForRole,
    resolveScope: employeeScope,
    contextPolicy: policy(false, 50),
    modelTier: "fast",
  },
  finance: {
    systemPrompt: FINANCE_PROMPT,
    toolsFactory: createToolsForRole,
    resolveScope: employeeScope,
    contextPolicy: policy(false, 50),
    modelTier: "strong",
  },
  super_admin: {
    systemPrompt: SUPER_ADMIN_PROMPT,
    toolsFactory: createToolsForRole,
    resolveScope: employeeScope,
    contextPolicy: policy(false, 50),
    modelTier: "strong",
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
