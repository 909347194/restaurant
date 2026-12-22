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
  sendStoreChatImageBinaryHandler,
  sendStoreChatImageHandler,
  sendStoreChatMessageHandler,
  uploadStoreChatImageOriginalHandler,
} from "./chat.controller.js";

export const chatRouter: Router = Router();
chatRouter.use(authenticate, requirePasswordChanged);
chatRouter.get("/store", getStoreGroupHandler);
// 群聊列表：门店员工只返回本店 1 条；总部职能域返回数据范围内全部门店群（未读 + 最新消息）
chatRouter.get("/groups", listStoreChatGroupsHandler);
chatRouter.get("/messages", listStoreChatMessagesHandler);
chatRouter.post("/messages", sendStoreChatMessageHandler);
// 拍照发图片：聊天展示用压缩图，服务端校验 JPEG 后写本地目录，DB 只存相对 URL（随 90 天保留期清理）
chatRouter.post("/images", sendStoreChatImageHandler);
// 压缩图二进制流式上传（Content-Type: image/jpeg，元数据在 query）——旧 Base64 接口保留过渡
chatRouter.post("/images/binary", sendStoreChatImageBinaryHandler);
// 补传原图：正文为图片二进制流（JPEG/PNG/WebP），保存到相册时用；不阻塞消息发送，失败保持 PENDING 可重试。
// 不再使用 express.raw：service 内边读边写盘（限制 20MB），避免整包内存驻留。
chatRouter.post("/images/:messageId/original", uploadStoreChatImageOriginalHandler);
// 未读：GET 只读查询（无门店群时返回 unreadCount=0，不报错）；POST 标记已读到服务端当前时刻
chatRouter.get("/unread", getStoreUnreadHandler);
chatRouter.post("/read", markStoreChatReadHandler);
