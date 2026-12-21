/**
 * chat route：独立前缀 /api/v1/chat（门店全员群 · 对讲机式即时沟通）。
 * 读/写门槛：登录 + 已改初始密码；不额外要求管理权限——普通员工也要能全员互通。
 * 门店归属与是否可发言在 service 内按 ALS 身份 + resolveStoreScope 判定。
 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import {
  getStoreGroupHandler,
  getStoreUnreadHandler,
  listStoreChatGroupsHandler,
  listStoreChatMessagesHandler,
  markStoreChatReadHandler,
  sendStoreChatMessageHandler,
} from "./chat.controller.js";

export const chatRouter: Router = Router();
chatRouter.use(authenticate, requirePasswordChanged);
chatRouter.get("/store", getStoreGroupHandler);
// 群聊列表：门店员工只返回本店 1 条；总部职能域返回数据范围内全部门店群（未读 + 最新消息）
chatRouter.get("/groups", listStoreChatGroupsHandler);
chatRouter.get("/messages", listStoreChatMessagesHandler);
chatRouter.post("/messages", sendStoreChatMessageHandler);
// 未读：GET 只读查询（无门店群时返回 unreadCount=0，不报错）；POST 标记已读到服务端当前时刻
chatRouter.get("/unread", getStoreUnreadHandler);
chatRouter.post("/read", markStoreChatReadHandler);
