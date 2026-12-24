import { PERMISSIONS, type AuthUser } from "@restaurant/shared";

import {
  canManageSchedule,
  canViewSalesReport,
  hasPermission,
  isHeadquarters,
} from "@/src/core/permissions/access";

/**
 * 工作台入口的可见性谓词（纯函数，无图标/无 UI 依赖，可在 node 环境直接单测）。
 *
 * 与 entries.ts 分开放的原因：entries.ts 顶部 import 了 lucide-react-native（图标组件），
 * 在 vitest 的 node 环境里载入会拉到 react-native 的 Flow 语法；把「谁能看到哪个入口」
 * 抽到这里，角色 × 入口矩阵就能用单测锁住（test/workbench-role-access.test.ts）。
 *
 * 口径（与后端权限码同源，端侧只做交互层显隐）：
 * - 门店作业类入口一律 `notHeadquarters`：总部职能域（财务 / 超管）不绑定门店、不做店内作业。
 *   2026-12-22 起排班（schedule:manage）只授店长 / 厨师长（副厨师长继承）；考勤由门店管理：读（attendance:read，看板 / 工时汇总）
 *   与写（attendance:manage，补卡 / 复核）两枚码都只授店长 / 经理 / 厨师长（副厨师长继承），总部当前不持考勤权限
 *   （管理端按职能负责，待未来总部人事职能落地再授 attendance:read）。
 *   因此 App 端的工作台入口对总部一律不显示。
 * - 工作台只保留底栏/「我」到不了的管理动作：考勤管理、排班与休息安排、公告（完整列表）、经营数据；
 *   签到打卡、我的排班、工资、门店现场、顾客点单不再在 工作台重复摆入口。
 * - 移动结账尚未接入：门店现场当前只读，未来开放时再恢复独立入口（保留 pos:cashier:write 权限口径）。
 * - 经营数据按 report:sales:read（门店管理层 + 财务 / 超管）。
 */
export type WorkbenchEntryKey =
  | "attendanceManage"
  | "shiftRequest"
  | "announcement"
  | "salesReport";

/** 已登录的门店账号（未登录一律不给入口；总部职能域走独立视角） */
const notHeadquarters = (user: AuthUser | null): boolean => Boolean(user) && !isHeadquarters(user);
const signedIn = (user: AuthUser | null): boolean => Boolean(user);

export const WORKBENCH_VISIBILITY: Record<WorkbenchEntryKey, (user: AuthUser | null) => boolean> = {
  attendanceManage: (user) =>
    notHeadquarters(user) && hasPermission(user, PERMISSIONS.ATTENDANCE_MANAGE),
  shiftRequest: (user) => notHeadquarters(user) && canManageSchedule(user),
  announcement: signedIn,
  salesReport: canViewSalesReport,
};

/** 声明顺序（与 entries.ts 的入口顺序一致：门店管理 → 经营与信息），供单测断言 */
export const WORKBENCH_ENTRY_ORDER: readonly WorkbenchEntryKey[] = [
  "attendanceManage",
  "shiftRequest",
  "announcement",
  "salesReport",
];

/** 某账号在工作台能看到的入口键（按声明顺序） */
export function visibleWorkbenchKeys(user: AuthUser | null): WorkbenchEntryKey[] {
  return WORKBENCH_ENTRY_ORDER.filter((key) => WORKBENCH_VISIBILITY[key](user));
}
