import { Redirect } from "expo-router";

import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import { ReportScreen } from "@/src/modules/report/screens/report-screen";

export default function DataTabScreen() {
  const user = useSessionStore((state) => state.user);
  // 数据 Tab 只属于总部视角；门店员工从工作台「经营数据」入口进入
  if (!isHeadquarters(user)) return <Redirect href="/" />;
  return <ReportScreen embedded />;
}
