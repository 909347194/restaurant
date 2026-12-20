import type {
  Announcement,
  AnnouncementListResponse,
  CreateAnnouncementInput,
} from "@restaurant/shared";
import { http } from "@/api/http";

/**
 * 公告管理接口（Web 管理后台，唯一发布入口；默认仅超管 announcement:publish）。
 * 员工 App 仅调用只读接口（/active、/、/:id/read），不提供任何发布/撤回能力。
 */
export const announcementApi = {
  /** 管理列表：全部公告（含未开始 / 已过期 / 已撤回） */
  manageList: () => http.get<AnnouncementListResponse>("/announcements/manage"),
  /** 发布（startAt 在未来则定时生效；到时间自动出现在员工群聊顶部，过期自动消失） */
  publish: (input: CreateAnnouncementInput) => http.post<Announcement>("/announcements", input),
  /** 撤回（立即从 App 消失） */
  revoke: (id: string) => http.delete<Announcement>(`/announcements/${id}`),
};
