/**
 * 公告口径（Web 管理后台发布 → 员工 App 只读）。
 *
 * 业务规则（用户 2026-12-21 确认）：
 * - **只在 Web 管理后台发布**（权限 `announcement:publish`，默认仅超管持有；店长/厨师长等门店角色一律不能发）；
 * - **展示位置**：员工 App 首页（门店群聊）顶部的悬浮条；员工端只加载、按服务端时间窗渲染，不做编辑入口；
 * - **时效**：每条公告都有 `startAt ~ endAt`；到 `endAt` 自动过期消失（服务端按当前时间过滤，不依赖客户端定时任务）；
 *   未到 `startAt` 的公告不展示（定时生效）；
 * - 发布对象：`storeId = null` 表示全部门店；填门店 id 只对该门店员工可见；
 * - 撤回：管理端可撤回（`revokedAt`），撤回后立即消失。
 */

/** 公告状态（服务端按当前时间与撤回时间计算，客户端不自行推断） */
export const ANNOUNCEMENT_STATUSES = ["SCHEDULED", "ACTIVE", "EXPIRED", "REVOKED"] as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

export const ANNOUNCEMENT_STATUS_LABELS: Record<AnnouncementStatus, string> = {
  SCHEDULED: "未开始",
  ACTIVE: "展示中",
  EXPIRED: "已过期",
  REVOKED: "已撤回",
};

/** 标题 / 正文长度上限（悬浮条标题会截断，但数据层仍限制，避免管理端贴整篇文章） */
export const ANNOUNCEMENT_TITLE_MAX = 60;
export const ANNOUNCEMENT_BODY_MAX = 2000;

/** 单条公告最长持续天数（超过视为配置错误：时效公告不该挂半年） */
export const ANNOUNCEMENT_MAX_DURATION_DAYS = 31;

/** 员工端列表最多返回条数（含已过期归档） */
export const ANNOUNCEMENT_LIST_LIMIT = 50;
