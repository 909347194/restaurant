import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import { StoreHubScreen } from "@/src/modules/pos/screens/store-hub-screen";
import { StoreListScreen } from "@/src/modules/store/screens/store-list-screen";

/**
 * 门店 Tab：
 * - 门店员工 / 店长：门店 Hub（顶部等宽三列 Tab：现场 / 顾客 / 后厨）；「现场」= 本店桌态大盘，「顾客」= 本店顾客桌台接待，「后厨」= 本店 KDS 待上工单（只读，与后厨大屏同步）；
 * - 总部职能域：全部门店列表，选店进店查看现场（只读巡检），不提供顾客接待入口。
 *
 * 注意：「首页」仍是同事群（StoreChatScreen），顾客入口只落在这里。
 */
export default function StoreTabScreen() {
  const user = useSessionStore((state) => state.user);
  if (isHeadquarters(user)) return <StoreListScreen />;
  return <StoreHubScreen />;
}