import { z } from "zod";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_MAX_DURATION_DAYS,
  ANNOUNCEMENT_STATUSES,
  ANNOUNCEMENT_TITLE_MAX,
} from "../constants/announcement.js";

/**
 * 公告契约（Web 管理后台发布 + 员工 App 只读）。
 *
 * 员工端：
 * - `GET /api/v1/announcements/active` 当前生效（startAt ≤ now < endAt 且未撤回、对本人门店可见）
 * - `GET /api/v1/announcements` 全部（含已过期/未开始，倒序，最多 50 条），带 `read`
 * - `POST /api/v1/announcements/:id/read` 标记已读（幂等）
 * 管理端（`announcement:publish`，默认仅超管）：
 * - `POST /api/v1/announcements` 发布（定时生效）
 * - `DELETE /api/v1/announcements/:id` 撤回（立即消失）
 * - `GET /api/v1/announcements/manage` 管理列表（含已撤回）
 */
const isoDateTime = z.string().datetime({ offset: true, message: "时间须为 ISO8601 带时区" });

export const createAnnouncementSchema = z
  .object({
    title: z.string().trim().min(1, "请填写公告标题").max(ANNOUNCEMENT_TITLE_MAX, "标题过长"),
    body: z.string().trim().min(1, "请填写公告内容").max(ANNOUNCEMENT_BODY_MAX, "内容过长"),
    /** null = 全部门店；有值只对该门店员工可见 */
    storeId: z.string().uuid().nullable().optional(),
    startAt: isoDateTime,
    endAt: isoDateTime,
  })
  .superRefine((value, ctx) => {
    const start = new Date(value.startAt).getTime();
    const end = new Date(value.endAt).getTime();
    if (!(end > start)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endAt"],
        message: "结束时间必须晚于开始时间",
      });
      return;
    }
    const maxMs = ANNOUNCEMENT_MAX_DURATION_DAYS * 86_400_000;
    if (end - start > maxMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endAt"],
        message: `单条公告最长持续 ${ANNOUNCEMENT_MAX_DURATION_DAYS} 天`,
      });
    }
  });
export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;

export const announcementSchema = z.object({
  id: z.string(),
  /** null = 全部门店 */
  storeId: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  createdAt: z.string(),
  createdByName: z.string(),
  revokedAt: z.string().nullable(),
  /** 服务端按当前时间与撤回状态算好，客户端只按它渲染 */
  status: z.enum(ANNOUNCEMENT_STATUSES),
  /** 当前登录者是否已读（详情/悬浮条打开后为 true） */
  read: z.boolean(),
});
export type Announcement = z.infer<typeof announcementSchema>;

export const announcementListResponseSchema = z.object({
  items: z.array(announcementSchema),
});
export type AnnouncementListResponse = z.infer<typeof announcementListResponseSchema>;

export const announcementReadResponseSchema = z.object({
  readAt: z.string(),
});
export type AnnouncementReadResponse = z.infer<typeof announcementReadResponseSchema>;
