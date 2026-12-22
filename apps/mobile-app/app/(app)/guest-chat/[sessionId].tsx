import { GuestChatScreen } from "@/src/modules/guest-chat/screens/guest-chat-screen";

/** 单桌顾客对话：仅通过门店页「顾客」列表进入，路由参数带 sessionId 绑定本桌 */
export default function GuestChatRoute() {
  return <GuestChatScreen />;
}