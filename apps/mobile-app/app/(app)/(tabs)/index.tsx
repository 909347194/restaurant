import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters } from "@/src/core/permissions/access";
import { ChatGroupsScreen } from "@/src/modules/chat/screens/chat-groups-screen";
import { StoreChatScreen } from "@/src/modules/chat/screens/store-chat-screen";

/**
 * 首页 Tab：
 * - 门店员工 / 店长：直接是本店全员群（一个门店一个群，打开就能说话）；
 * - 总部职能域：全部门店群列表（选店进群，可跨店发言）。
 */
export default function HomeTabScreen() {
  const user = useSessionStore((state) => state.user);
  if (isHeadquarters(user)) return <ChatGroupsScreen />;
  return <StoreChatScreen />;
}
