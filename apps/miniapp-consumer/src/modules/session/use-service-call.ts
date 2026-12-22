import { useEffect, useRef, useState } from "react";

import { consumerErrorMessage } from "@restaurant/consumer-core";

import { consumerApi, track } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import {
  SERVICE_CALL_COOLDOWN_MS,
  useGuestChatStore,
} from "@/shared/stores/guest-chat";

/**
 * 「呼叫服务员到桌」共享逻辑（服务面板 / 聊天页快捷按钮 / 状态提示）：
 * 服务端有 30 秒去重，本机再加一层同样的冷却（持久化到 Taro storage），避免连点。
 */
export interface ServiceCallState {
  calling: boolean;
  /** 冷却剩余秒数（0 = 可再次呼叫） */
  remaining: number;
  canCall: boolean;
  call: () => Promise<boolean>;
}

export function useServiceCall(sessionId: string, token: string): ServiceCallState {
  const calledAt = useGuestChatStore((state) => state.calledAt[sessionId] ?? 0);
  const [calling, setCalling] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const inFlightRef = useRef(false);

  // 首次挂载时从本地存储恢复冷却时间
  useEffect(() => {
    if (!sessionId) return;
    useGuestChatStore.getState().calledAtFor(sessionId);
  }, [sessionId]);

  const remaining =
    calledAt > 0
      ? Math.max(0, Math.ceil((calledAt + SERVICE_CALL_COOLDOWN_MS - nowMs) / 1000))
      : 0;
  const cooling = remaining > 0;

  useEffect(() => {
    if (!cooling) return;
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [cooling]);

  async function call(): Promise<boolean> {
    if (inFlightRef.current || calling || remaining > 0 || !sessionId || !token) return false;
    inFlightRef.current = true;
    setCalling(true);
    try {
      const result = await consumerApi.callStaff(token, {});
      toast(result.deduped ? "已提醒过服务员，请稍候" : "已通知服务员，请稍候", "success");
      track("call_staff", { deduped: result.deduped }, token);
      useGuestChatStore.getState().markServiceCalled(sessionId);
      setNowMs(Date.now());
      return true;
    } catch (error) {
      toast(consumerErrorMessage(undefined, error instanceof Error ? error.message : undefined));
      return false;
    } finally {
      inFlightRef.current = false;
      setCalling(false);
    }
  }

  return {
    calling,
    remaining,
    canCall: !!sessionId && !!token && remaining === 0 && !calling,
    call,
  };
}