import type { ReactNode } from "react";
import { Redirect } from "expo-router";

import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";

/**
 * 门店视角专属页面守卫（点单 / 考勤 / 排班 / 工资等）。
 *
 * 总部职能账号走独立的总部视角，不应该进入店内作业页：底栏与工作台入口已隐藏，
 * 这里兜底深链/旧书签直达（`/ordering`、`/attendance` 等），一律重定向回首页。
 * 只做体验，不是安全边界——真正的准入在后端权限与数据范围。
 */
export function StoreStaffOnly({ children }: { children: ReactNode }) {
  const user = useSessionStore((state) => state.user);
  if (isHeadquarters(user)) return <Redirect href="/" />;
  return <>{children}</>;
}