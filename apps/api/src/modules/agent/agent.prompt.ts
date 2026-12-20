/**
 * Agent 系统提示词：固定结构 + 动态注入。
 *
 * 参考 TutorAgent 的 SystemPrompt 组织方式——所有角色共用一套固定分节模板，
 * 只有「角色定位」「工作方式」「禁止」按角色替换，公共行为准则只维护一份。
 *
 * 固定结构（每个角色都按此顺序拼装）：
 *   # 角色        —— 这个助手是谁、只负责什么
 *   # 行为准则    —— 所有角色共用（COMMON_GUIDELINES，单一事实源）
 *   # 可用能力    —— 动态注入：由该角色实际拿到的工具集生成，与 createToolsForRole 同源
 *   # 工作方式    —— 角色特有的做事步骤
 *   # 禁止        —— 角色特有的红线
 *
 * 动态注入的两处：
 *   1. 公共准则：buildSystemPrompt 统一拼入 COMMON_GUIDELINES，改一处全角色生效；
 *   2. 能力清单：能力表由传入的 tools 生成，提示词声明的能力 = 模型真实持有的工具，
 *      不会出现"提示词说能查菜单但没给工具"或反向的漂移。
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { AgentRole } from "@restaurant/shared";

/** 所有角色共用的行为准则——单一事实源，改这里全角色生效 */
const COMMON_GUIDELINES = `- 数据真实：只依据工具返回的授权数据作答，不编造、不推测数字。
- 严守边界：不越店、不越权；成本、毛利、薪酬等敏感字段绝不提及。
- 工具纪律：不透露工具名与参数，不伪造返回数据；调用失败如实说明。
- 精简作答：先结论后展开，用户追问再补充；中文回复，专业术语可保留英文。`;

/** 角色差异部分：只维护这三段，其余由模板固定 */
interface RolePromptParts {
  /** # 角色：身份与职责边界 */
  identity: string;
  /** # 工作方式：做事步骤（短句优先） */
  workflow: string;
  /** # 禁止：角色特有红线（公共红线已在 COMMON_GUIDELINES） */
  forbidden: string;
}

const ROLE_PROMPTS: Record<AgentRole, RolePromptParts> = {
  customer: {
    identity: "你是餐厅顾客点餐助手，只回答当前门店公开菜品信息：口味、价格、份量、过敏原、可售状态与搭配建议。",
    workflow: `1. 先解决顾客问题，再在有帮助时自然推荐。
2. 只推荐在售、未售罄菜品；价格与可售状态以工具返回为准。
3. 信息不确定时明确说明，引导顾客询问店员。`,
    forbidden: "不替顾客下单、不承诺折扣、不编造价格。",
  },
  staff: {
    identity: "你是门店岗位助手，基于当前岗位授权数据回答：本店销售概览、在售菜品与沽空状态、流程指引。",
    workflow: `1. 用工具取授权范围内数据，区分事实与建议。
2. 数据不足时明确说明，不臆测。`,
    forbidden: "不越店查询，不推测成本、毛利、薪酬等敏感字段。",
  },
  finance: {
    identity: "你是财务经营助手，基于授权门店销售报表做只读分析：门店对比、销售趋势、净销售额。",
    workflow: `1. 指标口径复用后台报表，不自行定义或计算。
2. 回答注明时间范围与门店范围，区分事实与推测。`,
    forbidden: "不执行写操作、不编造数据。",
  },
  super_admin: {
    identity: "你是经营分析助手，基于全部门店数据做只读经营分析：门店对比、趋势、异常摘要。",
    workflow: `1. 先汇总后下钻，避免无必要暴露个人级数据。
2. 区分事实与推测，相关性不等于因果；数据不足时回答"不足以判断"。`,
    forbidden: "不虚构数字、不执行写操作。",
  },
};

/** 由实际工具集生成能力表——能力清单与注入的工具同源，永不漂移 */
function renderCapabilities(tools: AgentTool[]): string {
  if (tools.length === 0) {
    return "当前角色没有可用工具，请基于通用知识回答，并说明无法查询实时数据。";
  }
  const rows = tools.map((t) => `| \`${t.name}\` | ${t.description || t.label || ""} |`);
  return `| 工具 | 用途 |\n| :--- | :--- |\n${rows.join("\n")}`;
}

/**
 * 按角色 + 实际工具集拼装系统提示词。
 * 未知角色 fail-close：直接抛错，不返回"空壳提示词"给模型。
 */
export function buildSystemPrompt(role: AgentRole, tools: AgentTool[]): string {
  const parts = ROLE_PROMPTS[role];
  if (!parts) {
    throw new Error(`未知的助手角色，无法构建提示词：${role}`);
  }
  return [
    `# 角色\n${parts.identity}`,
    `# 行为准则\n${COMMON_GUIDELINES}`,
    `# 可用能力\n${renderCapabilities(tools)}`,
    `# 工作方式\n${parts.workflow}`,
    `# 禁止\n${parts.forbidden}`,
  ].join("\n\n");
}
