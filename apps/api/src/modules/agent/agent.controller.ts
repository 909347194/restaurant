/**
 * Agent controller：普通 JSON 对话 + SSE 流式对话 + 会话历史。
 * 身份/角色/门店全部由服务端上下文推导，请求体只含 sessionId + message。
 * 无 try-catch（全局错误中间件兜底）；仅 SSE 因流已开始须自行发 error 事件。
 */
import type { Request, Response } from "express";
import {
  agentChatSchema,
  agentListSessionsSchema,
  agentSessionIdParamSchema,
  type AgentSseEvent,
} from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { success } from "../../core/response/index.js";
import { getAgentService } from "./agent.instance.js";

/** 普通对话：一次性返回完整结果 */
export async function chatHandler(req: Request, res: Response): Promise<void> {
  const input = agentChatSchema.parse(req.body);
  success(res, await getAgentService().chat(input));
}

/** SSE 流式对话：text_delta / tool_call / tool_result / ui_action / done / error */
export async function streamChatHandler(req: Request, res: Response): Promise<void> {
  const input = agentChatSchema.parse(req.body);

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  // event 类型收窄到共享常量，杜绝手写事件名漂移（新增/改名事件在此处即报错）
  const send = (event: AgentSseEvent, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const result = await getAgentService().chat({
      ...input,
      onDelta: (text) => send("text_delta", { text }),
      onToolEvent: (event) => send(event.type === "tool_start" ? "tool_call" : "tool_result", event),
    });
    for (const action of result.uiActions ?? []) send("ui_action", action);
    send("done", { sessionId: result.sessionId, messageCount: result.messages.length });
  } catch (err) {
    const message = err instanceof BusinessError ? err.bizMessage : err instanceof Error ? err.message : "对话失败";
    send("error", { message });
  } finally {
    res.end();
  }
}

/** 会话列表（顾客落库；内部为空） */
export async function listSessionsHandler(req: Request, res: Response): Promise<void> {
  const query = agentListSessionsSchema.parse(req.query);
  success(res, await getAgentService().listSessions(query.page, query.pageSize));
}

/** 会话详情（顾客，按 guestId 越权校验） */
export async function getSessionHandler(req: Request, res: Response): Promise<void> {
  const { id } = agentSessionIdParamSchema.parse(req.params);
  success(res, await getAgentService().getSession(id));
}

/** 当前角色信息 */
export async function roleInfoHandler(_req: Request, res: Response): Promise<void> {
  success(res, getAgentService().currentRoleInfo());
}
