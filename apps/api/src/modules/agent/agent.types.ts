/**
 * Agent 运行时抽象：把「可对话的 Agent 实例」收敛成最小接口。
 * 生产用真实 pi Agent（结构天然满足），测试注入 fake（state/subscribe/prompt），
 * 这样服务层逻辑（落库、窗口裁剪、UI Action）可脱离真实 LLM 验证。
 */
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";

export interface AgentLike {
  state: { messages: AgentMessage[] };
  subscribe: (fn: (event: AgentEvent) => void) => () => void;
  prompt: (message: string) => Promise<unknown>;
}

export interface AgentFactoryInput {
  sessionId: string;
  systemPrompt: string;
  tools: AgentTool[];
  model: Model<Api>;
  history: AgentMessage[];
  windowSize: number;
}

export type AgentFactory = (input: AgentFactoryInput) => AgentLike;
