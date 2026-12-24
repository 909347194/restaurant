import {
  BarChart3,
  ClipboardList,
  Megaphone,
  Users,
} from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";
import type { AuthUser } from "@restaurant/shared";

import type { FeatureKey } from "@/src/core/features/availability";

import { WORKBENCH_VISIBILITY } from "./visibility";

/**
 * 工作台入口表（App 的「管理工具」唯一事实源）。
 *
 * 定位：只放**底栏 /「我」到不了的管理动作**，不做第二套导航。
 * - 签到打卡、我的排班、工资在「考勤」Tab 与「我」页；
 * - 门店现场、顾客接待在「门店」Tab；
 * - 代客点单在中央「点单」Tab；
 * - 公告有群聊顶部条 + 工作台完整列表（历史公告需要单独入口）。
 * 移动结账当前未接入：门店现场保持只读，收款 / 结账 / 清台仍在桌面收银台；
 * 若未来开放，沿 pos:cashier:write 与现有 PayOrderSheet / 收款接口恢复入口，不在当前版本放空入口。
 */
export type WorkbenchGroup = "today" | "me";

export const GROUP_LABELS: Record<WorkbenchGroup, string> = {
  today: "门店管理",
  me: "经营与信息",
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
    description: "门店与总部通知（含历史）",
    icon: Megaphone,
    href: "/announcements",
    feature: "announcement",
    group: "me",
    visible: WORKBENCH_VISIBILITY.announcement,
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
];

const GROUP_ORDER: readonly WorkbenchGroup[] = ["today", "me"];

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
