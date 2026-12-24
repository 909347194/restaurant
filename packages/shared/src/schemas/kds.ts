import { z } from "zod";
import { orderSchema } from "./order.js";
import {
  DEFAULT_KDS_ROTATE_SECONDS,
  KDS_ROTATE_ORDERS,
  KDS_ROTATE_SECONDS_MAX,
  KDS_ROTATE_SECONDS_MIN,
} from "../constants/kds.js";

/** 每桌停留秒数：整数，2–30 秒 */
export const kdsRotateSecondsSchema = z
  .number({ invalid_type_error: "轮换间隔须为数字" })
  .int("轮换间隔须为整数秒")
  .min(KDS_ROTATE_SECONDS_MIN, `轮换间隔最短 ${KDS_ROTATE_SECONDS_MIN} 秒`)
  .max(KDS_ROTATE_SECONDS_MAX, `轮换间隔最长 ${KDS_ROTATE_SECONDS_MAX} 秒`);

/** 后厨大屏展示配置（门店级，全店共用） */
export const kdsConfigSchema = z.object({
  /** 自动轮换：开=按停留时间逐桌轮换；关=固定当前桌，由后厨点右侧桌台切换 */
  autoRotate: z.boolean(),
  /** 每桌停留秒数：只控制节奏，不在大屏上显示 */
  rotateSeconds: kdsRotateSecondsSchema,
  /** 轮换顺序：先到先做 / 按桌号 */
  rotateOrder: z.enum(KDS_ROTATE_ORDERS),
  /** 是否在桌卡右上角显示"已等 X 分"（中性提示，非催促） */
  showWaitTime: z.boolean(),
});
export type KdsConfig = z.infer<typeof kdsConfigSchema>;

export const DEFAULT_KDS_CONFIG: KdsConfig = {
  autoRotate: true,
  rotateSeconds: DEFAULT_KDS_ROTATE_SECONDS,
  rotateOrder: "FIFO",
  showWaitTime: true,
};

/** KDS 工单输出：在订单契约上补充桌台人数，供后厨右侧队列展示 */
export const kdsTicketSchema = orderSchema.extend({
  partySize: z.number().int().positive().nullable().optional(),
});
export type KdsTicket = z.infer<typeof kdsTicketSchema>;

/** KDS 配置查询：门店必填 */
export const kdsConfigQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
});
export type KdsConfigQuery = z.infer<typeof kdsConfigQuerySchema>;

/** App 申请内嵌后厨看板换票（storeId 须在当前员工数据范围内） */
export const kdsEmbedTicketRequestSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
});
export type KdsEmbedTicketRequest = z.infer<typeof kdsEmbedTicketRequestSchema>;

/**
 * 内嵌看板换票结果：
 * App 拿 ticket 拼 `{managementAppUrl}/kds/entry?ticket=…` 交给 WebView，
 * Web 兑换出只读 KDS 会话后展示；员工令牌永远不进 WebView。
 */
export const kdsEmbedTicketSchema = z.object({
  storeId: z.string(),
  ticket: z.string(),
  expiresAt: z.string(),
  /** 管理端站内相对路径：`/kds/entry?ticket=…` */
  entryPath: z.string(),
});
export type KdsEmbedTicket = z.infer<typeof kdsEmbedTicketSchema>;

/** 内嵌看板公开兑换入参（ticket 一次性、120 秒） */
export const kdsEmbedSessionExchangeSchema = z.object({
  ticket: z.string().min(1, "缺少换票凭证"),
});
export type KdsEmbedSessionExchangeInput = z.infer<typeof kdsEmbedSessionExchangeSchema>;

/** 内嵌看板只读会话：token 仅能访问本店 KDS 只读接口与实时事件 */
export const kdsEmbedSessionSchema = z.object({
  token: z.string(),
  expiresAt: z.string(),
  storeId: z.string(),
  storeName: z.string(),
});
export type KdsEmbedSession = z.infer<typeof kdsEmbedSessionSchema>;
