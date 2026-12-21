import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import { StoreOverviewScreen } from "@/src/modules/pos/screens/store-overview-screen";
import { StoreListScreen } from "@/src/modules/store/screens/store-list-screen";

/**
 * 门店 Tab：
 * - 门店员工 / 店长：本店现场大盘（空桌 / 用餐中 / 待清台）；
 * - 总部职能域：全部门店列表，选店进店查看现场（只读巡检）。
 */
export default function StoreTabScreen() {
  const user = useSessionStore((state) => state.user);
  if (isHeadquarters(user)) return <StoreListScreen />;
  return <StoreOverviewScreen embedded />;
}
