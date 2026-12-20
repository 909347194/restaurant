/**
 * Agent 模型接入：基于 pi-ai 的 getModel，配置从环境变量读取。
 * - 密钥走 getApiKey 回调，不落库、不进日志；
 * - 测试环境不构建真实模型，由 AgentService 注入 fake（见 agent.test.ts）；
 * - 生产缺 Key 时在创建 Agent 处失败，不静默降级。
 */
import { getModel, type Api, type Model } from "@earendil-works/pi-ai";

export interface AgentModelConfig {
  provider: string;
  modelName: string;
  apiKey: string;
}

export interface AgentModelInfo {
  provider: string;
  modelName: string;
}

/** 构建 pi 模型实例；provider/model 非法时 getModel 返回 undefined，此处转成明确错误 */
export function buildModel(config: AgentModelConfig): Model<Api> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = getModel(config.provider as any, config.modelName);
  if (!model) {
    throw new Error(`不支持的模型组合：${config.provider}/${config.modelName}`);
  }
  return model;
}

/** 从配置得到 getApiKey 回调（pi 在发起请求时调用） */
export function buildGetApiKey(config: AgentModelConfig): (provider: string) => string | undefined {
  return (provider) => (provider === config.provider ? config.apiKey : undefined);
}

export function modelInfo(config: AgentModelConfig): AgentModelInfo {
  return { provider: config.provider, modelName: config.modelName };
}
