import type { AnnouncementListResponse, AnnouncementReadResponse } from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 公告接口（App，只读本人可见范围；发布/撤回只在 Web 管理后台）：
 * - active：当前生效（startAt ≤ now < endAt 且未撤回）→ 首页群聊顶部悬浮条；
 * - list：全部未撤回（含未开始/已过期）→ 公告列表页；
 * - markRead：打开详情即已读（幂等）。
 * 时效由服务端判定，App 只按服务端返回的 status 渲染，不自行按本地时钟猜测是否过期。
 */
export const announcementApi = {
  active: () => http.get<AnnouncementListResponse>("/announcements/active"),
  list: () => http.get<AnnouncementListResponse>("/announcements"),
  markRead: (id: string) => http.post<AnnouncementReadResponse>(`/announcements/${id}/read`),
};

export const announcementKeys = {
  all: ["announcement"] as const,
  active: (employeeId: string | null) => [...announcementKeys.all, "active", employeeId] as const,
  list: (employeeId: string | null) => [...announcementKeys.all, "list", employeeId] as const,
};
