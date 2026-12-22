import type {
  Announcement,
  AnnouncementListResponse,
  CreateAnnouncementInput,
} from "@restaurant/shared";
import { http } from "@/api/http";

/**
 * 公告管理接口（Web 管理端 · 总部职能域专用；路由门槛 = announcement:publish ∧ HQ 角色域）。
 * 店长虽也有 announcement:publish（发公告走 App，范围锁本店），但 web 公告页对店长不可见。
 * 契约直接取 @restaurant/shared：发布支持 scopeType(ALL|STORES) + storeIds(1..500)；
 * 管理列表含已撤回（revokedByName / revokedAt），员工端只读接口 /active、/、/:id/read 看不到已撤回公告。
 */
export const announcementApi = {
  /** 管理列表：数据范围内全部公告（含未开始 / 已过期 / 已撤回） */
  manageList: () => http.get<AnnouncementListResponse>("/announcements/manage"),
  /** 发布（startAt 在未来则定时生效；到时间自动出现在员工 App 群聊顶部，过期自动消失） */
  publish: (input: CreateAnnouncementInput) => http.post<Announcement>("/announcements", input),
  /** 撤回（立即从 App 消失，留撤回人/时间；重复撤回幂等） */
  revoke: (id: string) => http.delete<Announcement>(`/announcements/${id}`),
};
