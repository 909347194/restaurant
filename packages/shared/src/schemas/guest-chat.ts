import { z } from "zod";
import {
  GUEST_CHAT_CLIENT_MSG_ID_MAX,
  GUEST_CHAT_CONTENT_MAX,
  GUEST_CHAT_KINDS,
  GUEST_CHAT_MEDIA_MIMES,
  GUEST_CHAT_PAGE_SIZE_DEFAULT,
  GUEST_CHAT_PAGE_SIZE_MAX,
  GUEST_CHAT_SENDER_TYPES,
} from "../constants/guest-chat.js";
import { TABLE_SESSION_STATUSES } from "../constants/table-session.js";
import { CONSUMER_CLIENT_PLATFORMS } from "../constants/consumer.js";

/**
 * 顾客桌台聊天契约（设计 §5–§6）：顾客视图 DTO 只暴露本桌需要的字段。
 * 三条红线：
 * ① 顾客视图不出现 senderGuestId / storeId / 其他桌 sessionId / 员工手机号；
 * ② 消息 DTO 必带 clientMsgId（客户端靠它把乐观气泡替换成服务端消息）；
 * ③ 媒体不含公开 URL——读取必须带令牌走 `/consumer/chat/media/:id`。
 */

export const guestChatKindSchema = z.enum(GUEST_CHAT_KINDS);
export const guestChatSenderTypeSchema = z.enum(GUEST_CHAT_SENDER_TYPES);

/** 图片元数据（不含 URL；客户端凭 id 走鉴权接口读取） */
export const guestChatMediaSchema = z.object({
  id: z.string().uuid(),
  mime: z.enum(GUEST_CHAT_MEDIA_MIMES),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
});
export type GuestChatMedia = z.infer<typeof guestChatMediaSchema>;

/** 引用回复里的原消息摘要 */
export const guestChatReplyPreviewSchema = z.object({
  id: z.string().uuid(),
  kind: guestChatKindSchema,
  content: z.string().nullable(),
  mediaId: z.string().uuid().nullable(),
});
export type GuestChatReplyPreview = z.infer<typeof guestChatReplyPreviewSchema>;

/** 一条顾客桌台聊天消息（顾客视图 DTO） */
export const guestChatMessageSchema = z.object({
  id: z.string().uuid(),
  senderType: guestChatSenderTypeSchema,
  /** 员工姓名快照；顾客消息为 null（界面按「本桌顾客」渲染）；系统消息可写固定名 */
  senderName: z.string().nullable(),
  /**
   * 员工所属门店名称快照（顾客/员工界面统一展示门店名，不向顾客暴露内部职务）：
   * 员工消息为发送时所属门店名；顾客/系统消息为 null。旧消息缺失时由端上按会话门店名兜底。
   */
  senderStoreName: z.string().nullable().optional(),
  /** 员工角色快照（保留写入用于审计/内部数据，不再在聊天界面展示职务角标）；顾客/系统消息为空数组 */
  senderRoles: z.array(z.string()),
  kind: guestChatKindSchema,
  content: z.string().nullable(),
  media: guestChatMediaSchema.nullable(),
  replyTo: guestChatReplyPreviewSchema.nullable(),
  clientMsgId: z.string().min(1).max(GUEST_CHAT_CLIENT_MSG_ID_MAX),
  /** 会话内单调序号（分页游标 beforeSeq 与已读水位口径） */
  seq: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
});
export type GuestChatMessage = z.infer<typeof guestChatMessageSchema>;

/** `GET /consumer/chat`：本桌聊天状态（关闭态也返回 200，由 canSend=false 表达） */
export const guestChatStateSchema = z.object({
  enabled: z.boolean(),
  storeName: z.string(),
  sessionId: z.string().uuid(),
  tableName: z.string(),
  partySize: z.number().int().positive(),
  status: z.enum(TABLE_SESSION_STATUSES),
  canSend: z.boolean(),
  closedAt: z.string().nullable(),
  /** 服务端业务日（Asia/Shanghai 04:00 切分）与清空纪元；客户端据此管理缓存 */
  dayKey: z.string(),
  resetEpoch: z.number().int().nonnegative(),
});
export type GuestChatState = z.infer<typeof guestChatStateSchema>;

/** `GET /consumer/chat/messages`：按时间正序返回一页历史 */
export const guestChatMessagesPageSchema = z.object({
  messages: z.array(guestChatMessageSchema),
  hasMore: z.boolean(),
  dayKey: z.string(),
  resetEpoch: z.number().int().nonnegative(),
});
export type GuestChatMessagesPage = z.infer<typeof guestChatMessagesPageSchema>;

/** 历史分页查询参数：`beforeSeq` = 上一页最早一条消息的 seq 游标 */
export const guestChatMessagesQuerySchema = z.object({
  beforeSeq: z.coerce.number().int().positive().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(GUEST_CHAT_PAGE_SIZE_MAX)
    .default(GUEST_CHAT_PAGE_SIZE_DEFAULT),
});
export type GuestChatMessagesQuery = z.infer<typeof guestChatMessagesQuerySchema>;

/**
 * `POST /consumer/chat/messages` 入参：
 * - TEXT → content trim 后 1..500；
 * - IMAGE → mediaId 必填（且必须属于当前会话，由服务端校验）。
 */
const guestChatSendBaseSchema = z.object({
  kind: guestChatKindSchema,
  content: z.string().max(GUEST_CHAT_CONTENT_MAX * 4).optional(),
  mediaId: z.string().uuid().optional(),
  clientMsgId: z.string().min(1).max(GUEST_CHAT_CLIENT_MSG_ID_MAX),
});

/** 允许换行/制表符，其余 ASCII 控制字符视为非法 */
function hasIllegalControlChar(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- 消息协议需要显式识别并拒绝控制字符
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}

function refineGuestChatSend(
  input: { kind: "TEXT" | "IMAGE"; content?: string; mediaId?: string },
  ctx: z.RefinementCtx,
): void {
  if (input.kind === "TEXT") {
    const text = (input.content ?? "").trim();
    if (text.length < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content"], message: "消息内容不能为空" });
    } else if (hasIllegalControlChar(text)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content"], message: "消息包含非法字符" });
    } else if (text.length > GUEST_CHAT_CONTENT_MAX) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["content"],
        message: `消息最多 ${GUEST_CHAT_CONTENT_MAX} 字`,
      });
    }
  } else if (!input.mediaId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["mediaId"], message: "图片消息缺 mediaId" });
  }
}

export const guestChatSendInputSchema = guestChatSendBaseSchema.superRefine(refineGuestChatSend);
export type GuestChatSendInput = z.infer<typeof guestChatSendInputSchema>;

/** 员工端 `POST /chat/guest/messages` 入参：必须绑定目标桌台 sessionId，引用消息须同会话 */
export const guestChatStaffSendInputSchema = guestChatSendBaseSchema
  .extend({
    sessionId: z.string().uuid("桌台会话 ID 须为 UUID"),
    replyToMessageId: z.string().uuid("引用消息 ID 须为 UUID").optional(),
  })
  .superRefine(refineGuestChatSend);
export type GuestChatStaffSendInput = z.infer<typeof guestChatStaffSendInputSchema>;

/** 员工端单桌历史查询：sessionId 必填；beforeSeq = 上一页最早一条 seq 游标；limit 默认 30 最大 50 */
export const guestChatStaffMessagesQuerySchema = z.object({
  sessionId: z.string().uuid("桌台会话 ID 须为 UUID"),
  beforeSeq: z.coerce.number().int().positive().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(GUEST_CHAT_PAGE_SIZE_MAX)
    .default(GUEST_CHAT_PAGE_SIZE_DEFAULT),
});
export type GuestChatStaffMessagesQuery = z.infer<typeof guestChatStaffMessagesQuerySchema>;

/** 员工端标记某桌已读 */
export const guestChatStaffReadInputSchema = z.object({
  sessionId: z.string().uuid("桌台会话 ID 须为 UUID"),
});
export type GuestChatStaffReadInput = z.infer<typeof guestChatStaffReadInputSchema>;

/** `POST /consumer/chat/media`（multipart 字段 `file`）返回 */
export const guestChatMediaUploadResultSchema = z.object({
  mediaId: z.string().uuid(),
  mime: z.enum(GUEST_CHAT_MEDIA_MIMES),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
});
export type GuestChatMediaUploadResult = z.infer<typeof guestChatMediaUploadResultSchema>;

/** `POST /consumer/store-chat/threads`：按门店发起门店咨询线程（未扫码也可用） */
export const storeInquiryCreateThreadSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  /** 壳层渠道：H5 / WECHAT_MINI / ...；缺省按 H5 */
  channel: z.enum(CONSUMER_CLIENT_PLATFORMS).optional(),
});
export type StoreInquiryCreateThreadInput = z.infer<typeof storeInquiryCreateThreadSchema>;

/** 发起门店咨询线程返回：threadId + 仅用于本线程的 30 天咨询令牌 */
export const storeInquiryThreadResultSchema = z.object({
  threadId: z.string().uuid(),
  storeId: z.string(),
  guestLabel: z.string(),
  token: z.string().min(1),
  expiresAt: z.string(),
});
export type StoreInquiryThreadResult = z.infer<typeof storeInquiryThreadResultSchema>;

/** 员工端门店咨询线程摘要（并入门店顾客总览，避免 App 多一次轮询） */
export const storeInquiryStaffThreadSchema = z.object({
  threadId: z.string().uuid(),
  guestLabel: z.string(),
  state: z.enum(["ACTIVE", "CLOSED"]),
  closedAt: z.string().nullable(),
  lastMessage: z
    .object({
      kind: z.enum(["TEXT", "IMAGE"]),
      preview: z.string(),
      senderType: z.enum(["GUEST", "STAFF", "SYSTEM"]),
      createdAt: z.string(),
    })
    .nullable(),
  unreadCount: z.number().int().nonnegative(),
  waitingForReply: z.boolean(),
  lastAt: z.string(),
});
export type StoreInquiryStaffThread = z.infer<typeof storeInquiryStaffThreadSchema>;
