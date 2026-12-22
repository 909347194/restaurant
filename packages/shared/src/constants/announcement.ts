/**
 * 公告口径（2026-12-21 更新：店长 + 总部职能域可发布，Web / App 均可署名发布）。
 *
 * 业务规则：
 * - **谁能发**：权限 `announcement:publish` —— 默认授予 `店长 + 总部职能域（ROLE_DEFINITIONS.domain = HQ）`；
 *   未来新增的总部职能角色自动获得（见 rbac.ts 种子）；普通员工只读；
 * - **发给谁**（范围，服务端按数据范围收口）：`scopeType = ALL` 全部门店（仅总部域/跨店范围可发）
 *   或 `STORES` 指定门店 1..N（每个门店都要在发布者的数据范围内，店长天然只能选本店）；
 * - **署名**：发布人姓名 + 身份（`createdByName` / `createdByTitle`，发布时快照，不随调岗改名漂移）；
 * - **时间**：`startAt ~ endAt` 生效窗口（到点自动过期消失、未到点不展示，服务端按当前时间过滤，不依赖客户端定时任务）
 *   + `createdAt` 发布时刻 + `revokedAt` 撤回时刻；
 * - **可追溯**：发布/撤回写操作日志（含来源端 mobile-app / web-management）；撤回记撤回人（`revokedByName`）；
 * - **展示位置**：员工 App 首页（门店群聊）顶部的悬浮条（只显示生效中）；公告列表/详情带署名与范围。
 */

/** 公告范围：ALL = 全部门店；STORES = 指定门店集合（见 announcement_stores 关联表） */
export const ANNOUNCEMENT_SCOPE_TYPES = ["ALL", "STORES"] as const;
export type AnnouncementScopeType = (typeof ANNOUNCEMENT_SCOPE_TYPES)[number];

export const ANNOUNCEMENT_SCOPE_LABELS: Record<AnnouncementScopeType, string> = {
  ALL: "全部门店",
  STORES: "指定门店",
};

/** 指定门店公告最多选多少家门店（防误操作把请求撑爆） */
export const ANNOUNCEMENT_STORES_MAX = 500;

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
