import { z } from "zod";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_MAX_DURATION_DAYS,
  ANNOUNCEMENT_SCOPE_TYPES,
  ANNOUNCEMENT_STATUSES,
  ANNOUNCEMENT_STORES_MAX,
  ANNOUNCEMENT_TITLE_MAX,
} from "../constants/announcement.js";

/**
 * 公告契约（店长 + 总部职能域可发布；Web 管理后台与员工 App 共用同一套接口）。
 *
 * 员工端（所有登录者，只读本人数据范围内可见的公告）：
 * - `GET /api/v1/announcements/active` 当前生效（startAt ≤ now < endAt 且未撤回、对本人门店可见）
 * - `GET /api/v1/announcements` 全部（含已过期/未开始，倒序，最多 50 条），带 `read`
 * - `POST /api/v1/announcements/:id/read` 标记已读（幂等）
 * 发布端（`announcement:publish`：店长 + 总部职能域）：
 * - `POST /api/v1/announcements` 发布（定时生效；范围 ALL / STORES，按发布者数据范围校验）
 * - `DELETE /api/v1/announcements/:id` 撤回（立即消失；记撤回人）
 * - `GET /api/v1/announcements/manage` 管理列表（含已撤回）
 */
const isoDateTime = z.string().datetime({ offset: true, message: "时间须为 ISO8601 带时区" });

export const createAnnouncementSchema = z
  .object({
    title: z.string().trim().min(1, "请填写公告标题").max(ANNOUNCEMENT_TITLE_MAX, "标题过长"),
    body: z.string().trim().min(1, "请填写公告内容").max(ANNOUNCEMENT_BODY_MAX, "内容过长"),
    /** 新口径：范围类型 + 指定门店集合（STORES 时必填、至少 1 家） */
    scopeType: z.enum(ANNOUNCEMENT_SCOPE_TYPES).optional(),
    storeIds: z
      .array(z.string().uuid("门店 ID 须为 UUID"))
      .max(ANNOUNCEMENT_STORES_MAX, `指定门店最多 ${ANNOUNCEMENT_STORES_MAX} 家`)
      .optional(),
    /** 旧字段（兼容）：null = 全部门店；有值 = 单店 STORES。新调用方用 scopeType / storeIds */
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
    const scope = resolveAnnouncementScopeInput(value);
    if (value.scopeType === "ALL" && (value.storeIds?.length ?? 0) > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["storeIds"],
        message: "全部门店公告不能同时指定门店",
      });
    }
    if (
      value.scopeType === "STORES" &&
      scope.scopeType === "STORES" &&
      scope.storeIds.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["storeIds"],
        message: "请选择至少一个门店",
      });
    }
  });
export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;

/** 归一化后的公告范围（service 校验数据范围用） */
export type AnnouncementScopeInput =
  { scopeType: "ALL" } | { scopeType: "STORES"; storeIds: string[] };

/**
 * 把入参归一成二选一的范围：优先新字段（scopeType + storeIds），兼容旧字段 storeId：
 * - scopeType=ALL → ALL；scopeType=STORES → 去重后的 storeIds；
 * - 只给 storeIds → STORES；只给 storeId → STORES=[storeId]；什么都没给 → ALL（旧语义 storeId=null）。
 */
export function resolveAnnouncementScopeInput(input: {
  scopeType?: "ALL" | "STORES";
  storeIds?: readonly string[];
  storeId?: string | null;
}): AnnouncementScopeInput {
  const dedupe = (ids: readonly string[]): string[] => Array.from(new Set(ids));
  if (input.scopeType === "STORES") {
    return { scopeType: "STORES", storeIds: dedupe(input.storeIds ?? []) };
  }
  if (input.scopeType === "ALL") return { scopeType: "ALL" };
  if (input.storeIds && input.storeIds.length > 0) {
    return { scopeType: "STORES", storeIds: dedupe(input.storeIds) };
  }
  if (input.storeId) return { scopeType: "STORES", storeIds: [input.storeId] };
  return { scopeType: "ALL" };
}

/** 公告目标门店（DTO 展示用，带门店名） */
export const announcementStoreTargetSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type AnnouncementStoreTarget = z.infer<typeof announcementStoreTargetSchema>;

export const announcementSchema = z.object({
  id: z.string(),
  /** 旧字段：仅 STORES 且恰好 1 家门店时为该门店 id，其余为 null（新逻辑请看 scopeType / stores） */
  storeId: z.string().nullable(),
  /** 范围类型：ALL = 全部门店；STORES = 指定门店（stores 非空） */
  scopeType: z.enum(ANNOUNCEMENT_SCOPE_TYPES),
  /** 指定门店列表（ALL 时为空数组） */
  stores: z.array(announcementStoreTargetSchema),
  title: z.string(),
  body: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  createdAt: z.string(),
  /** 署名：发布人姓名 + 发布时身份快照（如「总部 · 超级管理员」「武汉光谷店 · 店长」） */
  createdByName: z.string(),
  createdByTitle: z.string(),
  revokedAt: z.string().nullable(),
  /** 撤回人姓名（未撤回为 null） */
  revokedByName: z.string().nullable(),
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
