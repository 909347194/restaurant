import {
  Armchair,
  BarChart3,
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  Megaphone,
  ScanLine,
  Users,
  Wallet,
} from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";
import type { AuthUser } from "@restaurant/shared";

import type { FeatureKey } from "@/src/core/features/availability";

import { WORKBENCH_VISIBILITY } from "./visibility";

/**
 * 工作台入口表（App 的"首页导航"唯一事实源）。
 *
 * 设计要点：入口本身是数据，不是布局。加一个功能 = 在这里加一行；
 * 权限变化 = 只改 visible 谓词。UI 只负责按 group 渲染，因此以后再分角色工作台
 * （老板版/店长版/后厨版）也不需要复制页面。
 *
 * href 一律指向真实路由；对应功能未接入时由页面自己渲染「待接入」占位，
 * 不做"点进去是空列表"的假入口。
 */
export type WorkbenchGroup = "today" | "floor" | "me";

export const GROUP_LABELS: Record<WorkbenchGroup, string> = {
  today: "今日",
  floor: "店内作业",
  me: "我的",
};

export interface WorkbenchEntry {
  key: string;
  title: string;
  description: string;
  icon: LucideIcon;
  href: string;
  feature: FeatureKey;
  group: WorkbenchGroup;
  visible: (user: AuthUser | null) => boolean;
}

export const WORKBENCH_ENTRIES: readonly WorkbenchEntry[] = [
  {
    key: "attendance",
    title: "签到打卡",
    description: "上班签到、下班签退",
    icon: ClipboardCheck,
    href: "/attendance",
    feature: "attendance",
    group: "today",
    visible: WORKBENCH_VISIBILITY.attendance,
  },
  {
    key: "schedule",
    title: "我的排班",
    description: "本月班次与休息日",
    icon: CalendarDays,
    href: "/schedule",
    feature: "schedule",
    group: "today",
    visible: WORKBENCH_VISIBILITY.schedule,
  },
  {
    key: "attendanceManage",
    title: "考勤管理",
    description: "看板、补卡、复核与工时",
    icon: ClipboardList,
    href: "/attendance-manage",
    feature: "attendanceManage",
    group: "today",
    // 考勤由门店管理：店长 / 经理 / 厨师长（副厨师长继承）持 attendance:read + attendance:manage；
    // 总部当前不持考勤权限（管理端按职能负责，待未来总部人事职能落地），入口对总部隐藏
    visible: WORKBENCH_VISIBILITY.attendanceManage,
  },
  {
    key: "shiftRequest",
    title: "排班与休息安排",
    description: "给后厨/前厅排班、批休息",
    icon: Users,
    href: "/schedule-manage",
    feature: "shiftRequest",
    group: "today",
    // 排班是店内作业：只给绑定了门店的管理者（店长 / 厨师长，副厨师长继承）。
    // 超管虽带 schedule:manage，但总部账号不绑定门店，进来只会看到「当前账号未绑定门店」的空页，入口对总部隐藏
    visible: WORKBENCH_VISIBILITY.shiftRequest,
  },
  {
    key: "announcement",
    title: "公告",
    description: "门店与总部通知",
    icon: Megaphone,
    href: "/announcements",
    feature: "announcement",
    group: "today",
    visible: WORKBENCH_VISIBILITY.announcement,
  },
  {
    key: "posTables",
    title: "门店现场",
    description: "桌态、在吃时长、未收金额",
    icon: Armchair,
    href: "/pos/tables",
    feature: "posTables",
    group: "floor",
    // 总部职能域不做店内作业（总部看全店走门店 Tab / 数据 Tab）
    visible: WORKBENCH_VISIBILITY.posTables,
  },
  {
    key: "posCheckout",
    title: "移动结账",
    description: "收款、清台（需经理线）",
    icon: Wallet,
    href: "/pos/tables",
    feature: "posCheckout",
    group: "floor",
    visible: WORKBENCH_VISIBILITY.posCheckout,
  },
  {
    key: "ordering",
    title: "顾客点单",
    description: "扫码打开顾客点单页（与桌上 H5 同一界面）",
    icon: ScanLine,
    href: "/ordering",
    feature: "ordering",
    group: "floor",
    // 顾客点单 / 代客点单只属于门店视角；总部账号无需点单
    visible: WORKBENCH_VISIBILITY.ordering,
  },
  {
    key: "salesReport",
    title: "经营数据",
    description: "销售趋势、客单价、商品排行",
    icon: BarChart3,
    href: "/reports",
    feature: "salesReport",
    group: "me",
    // 与后端 report:sales:read 同口径：门店管理层 + 财务/总部（跨店视角）
    visible: WORKBENCH_VISIBILITY.salesReport,
  },
  {
    key: "payroll",
    title: "工资",
    description: "按月查看应发、扣款与实发（只读）",
    icon: Wallet,
    href: "/payroll",
    feature: "payroll",
    group: "me",
    visible: WORKBENCH_VISIBILITY.payroll,
  },
];

const GROUP_ORDER: readonly WorkbenchGroup[] = ["today", "floor", "me"];

export interface WorkbenchSection {
  group: WorkbenchGroup;
  label: string;
  entries: WorkbenchEntry[];
}

export function buildWorkbench(user: AuthUser | null): WorkbenchSection[] {
  return GROUP_ORDER.map((group) => ({
    group,
    label: GROUP_LABELS[group],
    entries: WORKBENCH_ENTRIES.filter((entry) => entry.group === group && entry.visible(user)),
  })).filter((section) => section.entries.length > 0);
}
