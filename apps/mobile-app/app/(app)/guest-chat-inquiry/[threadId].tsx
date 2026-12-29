import { useLocalSearchParams } from "expo-router";

import { GuestChatScreen } from "@/src/modules/guest-chat/screens/guest-chat-screen";

/**
 * 门店咨询对话（推送通知/深链直达）：固定 INQUIRY 通道，
 * 路由参数 threadId 作为 sessionId 使用（后端员工咨询接口按 threadId 读写）。
 */
export default function StoreInquiryChatRoute() {
  const params = useLocalSearchParams<{ threadId?: string | string[] }>();
  const threadId = Array.isArray(params.threadId) ? params.threadId[0] : params.threadId;
  return <GuestChatScreen sessionIdOverride={threadId} channelOverride="INQUIRY" />;
}
