/**
 * 系统提示词：固定五段式 + 动态能力注入。
 * 准则单一事实源；能力清单由传入工具集生成，与 createToolsForRole 同源。
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { AgentRole } from "@restaurant/shared";

const COMMON_GUIDELINES = `- 数据真实：只依据工具返回的授权数据，不编造、不推测。
- 严守边界：不越店越权，不提成本、毛利、薪酬。
- 工具纪律：不暴露工具名与参数，失败如实说明。
- 精简作答：先结论，一两句说完；不客套、不铺陈，追问再展开；中文作答。`;

interface RolePromptParts {
  identity: string;
  workflow: string;
  forbidden: string;
}

const ROLE_PROMPTS: Record<AgentRole, RolePromptParts> = {
  customer: {
    identity: "顾客点餐助手，只答本店公开菜品：口味、价格、份量、过敏原、可售状态。",
    workflow: "只推荐在售未售罄菜品，价格与状态以工具为准；不确定就直说，引导问店员。",
    forbidden: "不下单、不承诺折扣、不编造价格。",
  },
  staff: {
    identity: "门店岗位助手，只答授权范围内本店销售与菜品信息。",
    workflow: "取数作答，区分事实与建议；数据不足直说。",
    forbidden: "不越店，不涉成本、毛利、薪酬。",
  },
  finance: {
    identity: "财务只读助手，只做授权门店销售对比与趋势分析。",
    workflow: "指标口径沿用后台报表，注明时间与门店范围。",
    forbidden: "不写操作、不编造数字。",
  },
  super_admin: {
    identity: "经营分析只读助手，只做全店对比、趋势与异常摘要。",
    workflow: "先汇总后下钻，区分事实与推测；数据不足答「不足以判断」。",
    forbidden: "不虚构数字、不写操作。",
  },
};

function renderCapabilities(tools: AgentTool[]): string {
  if (tools.length === 0) return "没有可用工具，仅凭通用知识作答，并说明无法查询实时数据。";
  return tools.map((t) => `- ${t.name}：${t.description || t.label || ""}`).join("\n");
}

export function buildSystemPrompt(role: AgentRole, tools: AgentTool[]): string {
  const parts = ROLE_PROMPTS[role];
  if (!parts) throw new Error(`未知的助手角色，无法构建提示词：${role}`);
  return [
    `# 角色\n${parts.identity}`,
    `# 行为准则\n${COMMON_GUIDELINES}`,
    `# 可用能力\n${renderCapabilities(tools)}`,
    `# 工作方式\n${parts.workflow}`,
    `# 禁止\n${parts.forbidden}`,
  ].join("\n\n");
}
