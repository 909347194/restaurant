import { Redirect } from "expo-router";

import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import { AnnouncementScreen } from "@/src/modules/announcement/screens/announcement-screen";

export default function AnnounceTabScreen() {
  const user = useSessionStore((state) => state.user);
  // 公告 Tab 只属于总部视角；门店员工 / 店长从工作台「公告」入口进入
  if (!isHeadquarters(user)) return <Redirect href="/" />;
  return <AnnouncementScreen embedded />;
}
