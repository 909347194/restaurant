/**
 * Agent route：同一套服务，两种鉴权入口。
 * - 顾客：/api/v1/agent/guest/*，挂 authenticateGuest（guestId 单店，会话落库）；
 * - 员工/财务/超管：/api/v1/agent/*，挂 authenticate + requirePasswordChanged（组织范围，不落库）。
 *
 * 角色不由路径决定，而由服务端从 ALS 身份推导（resolveAgentRole），路径只决定用哪套鉴权。
 * 顾客路由必须在 app.ts 先于员工路由注册，否则 /agent/guest/* 会被员工的
 * authenticate 当成员工令牌拦截。两类令牌密钥/typ 不同，绝不互相复用。
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import { authenticateGuest } from "../consumer/consumer.auth.js";
import {
  chatHandler,
  getSessionHandler,
  listSessionsHandler,
  roleInfoHandler,
  streamChatHandler,
} from "./agent.controller.js";

/** 内部人员入口：员工 / 财务 / 超管，数据范围由组织范围解析，对话不落库 */
export const agentRouter: Router = Router();
agentRouter.use(authenticate, requirePasswordChanged);
agentRouter.post("/chat", chatHandler);
agentRouter.post("/stream", streamChatHandler);
agentRouter.get("/role", roleInfoHandler);

/** 顾客入口：令牌绑定单店，会话与消息落库，强制 guestId 归属 */
export const guestAgentRouter: Router = Router();
guestAgentRouter.use(authenticateGuest);
guestAgentRouter.post("/chat", chatHandler);
guestAgentRouter.post("/stream", streamChatHandler);
guestAgentRouter.get("/sessions", listSessionsHandler);
guestAgentRouter.get("/sessions/:id", getSessionHandler);
guestAgentRouter.get("/role", roleInfoHandler);
