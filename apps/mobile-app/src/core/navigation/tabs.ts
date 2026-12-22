import type { AuthUser } from "@restaurant/shared";

import { canViewSalesReport, isHeadquarters } from "@/src/core/permissions/access";

/**
 * 底部 Tab 规格表（App 底栏的唯一事实源，与工作台入口表 workbench/entries.ts 同一思路）。
 *
 * 导航是数据：加一个 Tab / 加一种视角 = 在这里加一行规格 + 写 visible 谓词，
 * 布局与页面不复制。当前两种视角：
 * - 门店员工 / 店长：首页(群聊) / 门店 / 点单(中央凸起) / 考勤 / 我；
 * - 总部职能域（超管、财务及未来总部角色）：首页(群聊列表) / 门店(全部门店) /
 *   数据(经营数据，需 report:sales:read) / 公告 / 我 —— 无点单、无考勤，5 格平滑排布。
 *
 * 本文件保持纯数据（图标只存键名，由布局层映射组件），可在 node 环境直接单测。
 */
export type TabRouteName = "index" | "store" | "ordering" | "attendance" | "data" | "announce" | "me";

/** 图标键：布局层 `TAB_ICONS` 映射到具体 lucide 组件 */
export type TabIconKey = "chat" | "store" | "ordering" | "attendance" | "data" | "announcements" | "me";

export type TabPlacement = "normal" | "center";

export interface TabSpec {
  /** 路由文件名：app/(app)/(tabs)/<route>.tsx */
  route: TabRouteName;
  title: string;
  icon: TabIconKey;
  /** center = 栏外凸起的圆形主按钮（仅门店视角的「点单」；总部视角全部 normal） */
  placement: TabPlacement;
  visible: (user: AuthUser | null) => boolean;
}

const storeStaffOnly = (user: AuthUser | null): boolean => !isHeadquarters(user);
const headquartersOnly = (user: AuthUser | null): boolean => isHeadquarters(user);
const everyone = (): boolean => true;

export const TAB_SPECS: readonly TabSpec[] = [
  { route: "index", title: "首页", icon: "chat", placement: "normal", visible: everyone },
  { route: "store", title: "门店", icon: "store", placement: "normal", visible: everyone },
  {
    route: "ordering",
    title: "点单",
    icon: "ordering",
    placement: "center",
    visible: storeStaffOnly,
  },
  {
    route: "attendance",
    title: "考勤",
    icon: "attendance",
    placement: "normal",
    visible: storeStaffOnly,
  },
  {
    route: "data",
    title: "数据",
    icon: "data",
    placement: "normal",
    // 总部视角的数据 Tab：能力按权限（report:sales:read）判定，不按角色码硬编码
    visible: (user) => headquartersOnly(user) && canViewSalesReport(user),
  },
  { route: "announce", title: "公告", icon: "announcements", placement: "normal", visible: headquartersOnly },
  { route: "me", title: "我", icon: "me", placement: "normal", visible: everyone },
];

/** 当前账号应该看到的底栏（保持规格表顺序） */
export function visibleTabs(user: AuthUser | null): TabSpec[] {
  return TAB_SPECS.filter((tab) => tab.visible(user));
}

/** 某个 Tab 路由对当前账号是否隐藏（布局层据此设 href: null，页面层据此做路由守卫） */
export function isTabHidden(route: TabRouteName, user: AuthUser | null): boolean {
  return !TAB_SPECS.some((tab) => tab.route === route && tab.visible(user));
}