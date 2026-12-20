/**
 * AgentService 单例：进程内共享会话缓存与模型实例。
 * 测试可用 createAgentService 注入 fake model，不改业务代码。
 */
import { env } from "../../core/config/env.js";
import { AgentService, type AgentServiceOptions } from "./agent.service.js";

export function createAgentService(options?: Partial<AgentServiceOptions>): AgentService {
  return new AgentService({
    modelConfig: {
      provider: env.AI_MODEL_PROVIDER,
      modelName: env.AI_MODEL_NAME,
      ...(env.AI_MODEL_API_KEY ? { apiKey: env.AI_MODEL_API_KEY } : { apiKey: "" }),
    },
    ...options,
  });
}

let instance: AgentService | undefined;

/** 生产单例（首次调用时创建） */
export function getAgentService(): AgentService {
  if (!instance) instance = createAgentService();
  return instance;
}

/** 测试重置单例 */
export function resetAgentService(): void {
  instance = undefined;
}
