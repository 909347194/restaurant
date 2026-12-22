import type {
  Announcement,
  AnnouncementListResponse,
  AnnouncementReadResponse,
  CreateAnnouncementInput,
} from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 公告接口（员工端只读 + 店长 / 总部职能域可发布、撤回）：
 * - active：当前生效（startAt ≤ now < endAt 且未撤回）→ 首页群聊顶部悬浮条；
 * - list：全部未撤回（含未开始/已过期）→ 公告列表页；
 * - markRead：打开详情即已读（幂等）；
 * - manage：管理列表（含已撤回，带撤回人与撤回时刻）→ 有 announcement:publish 的账号看这份；
 * - publish：发布（范围 ALL 全部门店 / STORES 指定门店，服务端按数据范围校验）；
 * - revoke：撤回（立即消失，保留撤回留痕）。
 * 时效与范围可见性全部由服务端判定，App 只按服务端返回的 status / 字段渲染。
 */
export const announcementApi = {
  active: () => http.get<AnnouncementListResponse>("/announcements/active"),
  list: () => http.get<AnnouncementListResponse>("/announcements"),
  manage: () => http.get<AnnouncementListResponse>("/announcements/manage"),
  markRead: (id: string) => http.post<AnnouncementReadResponse>(`/announcements/${id}/read`),
  publish: (input: CreateAnnouncementInput) => http.post<Announcement>("/announcements", input),
  revoke: (id: string) => http.del<Announcement>(`/announcements/${id}`),
};

export const announcementKeys = {
  all: ["announcement"] as const,
  active: (employeeId: string | null) => [...announcementKeys.all, "active", employeeId] as const,
  list: (employeeId: string | null) => [...announcementKeys.all, "list", employeeId] as const,
  manage: (employeeId: string | null) => [...announcementKeys.all, "manage", employeeId] as const,
};
