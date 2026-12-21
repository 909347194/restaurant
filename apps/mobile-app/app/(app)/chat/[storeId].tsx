import { useLocalSearchParams } from "expo-router";

import { StoreChatScreen } from "@/src/modules/chat/screens/store-chat-screen";

/**
 * 指定门店群（总部从首页群聊列表点进）：栈页展示，复用门店群聊页。
 * storeId 由列表项带入；越权门店由后端 resolveStoreScope 拦 403，端上不做范围判断。
 */
export default function StoreChatRoute() {
  const params = useLocalSearchParams<{ storeId?: string | string[] }>();
  const raw = Array.isArray(params.storeId) ? params.storeId[0] : params.storeId;
  const storeId = typeof raw === "string" && raw.length > 0 ? raw : null;
  return <StoreChatScreen storeId={storeId} embedded={false} />;
}