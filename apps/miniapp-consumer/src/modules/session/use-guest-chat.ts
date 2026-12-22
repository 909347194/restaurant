import { useEffect, useState } from "react";

import type { GuestChatController, GuestChatSnapshot } from "@restaurant/consumer-core";

import {
  selectGuestChatSnapshot,
  useGuestChatStore,
} from "@/shared/stores/guest-chat";

/**
 * 取（或创建）当前桌的聊天控制器并保证首次启动：
 * - 控制器与状态机都在 consumer-core，多个页面共享同一实例（按 sessionId）；
 * - 页面不负责销毁控制器（菜单/购物车等页面可能仍在引用），凭据清理时统一 dispose。
 */
export function useGuestChatController(
  sessionId: string,
  token: string,
): { controller: GuestChatController | null; snapshot: GuestChatSnapshot } {
  const [controller, setController] = useState<GuestChatController | null>(null);

  useEffect(() => {
    if (!sessionId || !token) {
      setController(null);
      return;
    }
    const instance = useGuestChatStore.getState().ensure(sessionId);
    setController(instance);
    if (instance.getSnapshot().phase === "idle") {
      void instance.start();
    }
  }, [sessionId, token]);

  const snapshot = useGuestChatStore((state) => selectGuestChatSnapshot(state, sessionId));
  return { controller, snapshot };
}