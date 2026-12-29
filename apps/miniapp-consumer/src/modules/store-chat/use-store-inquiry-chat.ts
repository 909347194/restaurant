import { useCallback, useEffect, useRef, useState } from "react";

import {
  clearStoreInquiryCredential,
  connectConsumerRealtime,
  createGuestChatController,
  ensureStoreInquiryCredential,
  type GuestChatController,
  type GuestChatSnapshot,
  type RealtimeConnection,
} from "@restaurant/consumer-core";

import { realtimeAdapter } from "@/platform";
import { storageAdapter } from "@/platform/storage";
import { consumerApi } from "@/shared/api";
import { CLIENT_PLATFORM } from "@/shared/config/env";
import { selectGuestChatSnapshot, useGuestChatStore } from "@/shared/stores/guest-chat";
import { isMemberSessionValid, useMemberStore } from "@/shared/stores/member";

const EMPTY_SNAPSHOT: GuestChatSnapshot = {
  phase: "loading",
  enabled: null,
  state: null,
  bubbles: [],
  hasMore: false,
  loadingOlder: false,
  closed: false,
  error: null,
  lastSeenAt: null,
  unreadCount: 0,
  online: true,
  queuedCount: 0,
};

/**
 * 门店咨询控制器 hook：按 storeId 读取/创建独立咨询线程，复用 consumer-core 状态机与弱网 outbox。
 * 每个门店本地一份凭证与控制器，切换门店互不串线程。
 */
export function useStoreInquiryChat(storeId: string): {
  threadId: string;
  controller: GuestChatController | null;
  snapshot: GuestChatSnapshot;
  initializing: boolean;
  initError: string;
  retryInit: () => Promise<void>;
} {
  const [threadId, setThreadId] = useState("");
  const threadIdRef = useRef("");
  const [controller, setController] = useState<GuestChatController | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [initError, setInitError] = useState("");
  const memberSession = useMemberStore((state) => state.session);
  const memberToken = isMemberSessionValid(memberSession) ? memberSession.token : null;

  const boot = useCallback(
    async (forceNew = false) => {
      if (!storeId) return;
      setInitializing(true);
      setInitError("");
      let connection: RealtimeConnection | null = null;
      try {
        const credential = await ensureStoreInquiryCredential({
          api: consumerApi,
          storage: storageAdapter,
          storeId,
          channel: CLIENT_PLATFORM,
          memberToken,
          forceNew,
        });
        const instance = createGuestChatController({
          api: consumerApi,
          storage: storageAdapter,
          getToken: () => credential.token,
          sessionId: credential.threadId,
          chatKind: "STORE",
        });
        useGuestChatStore.getState().registerController(credential.threadId, instance);
        connection = connectConsumerRealtime(realtimeAdapter, credential.token, {
          onInvalidate: () => undefined,
          onChatMessage(payload) {
            if (payload.sessionId === credential.threadId) instance.onSocketMessage(payload);
          },
          onStatus(status) {
            if (status === "connected") void instance.refreshState();
          },
        });
        threadIdRef.current = credential.threadId;
        setThreadId(credential.threadId);
        setController(instance);
        await instance.start();
        const snap = instance.getSnapshot();
        if (snap.phase === "error") {
          clearStoreInquiryCredential(storageAdapter, storeId);
          setInitError(snap.error || "联系门店失败，请重试");
        }
      } catch (err) {
        setInitError(err instanceof Error ? err.message : "门店暂未开放在线咨询，请直接致电门店");
      } finally {
        setInitializing(false);
      }
      return () => {
        connection?.disconnect();
      };
    },
    [storeId, memberToken],
  );

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    void boot(false).then((dispose) => {
      if (cancelled) dispose?.();
      else cleanup = dispose;
    });
    return () => {
      cancelled = true;
      cleanup?.();
      const activeThread = threadIdRef.current;
      if (activeThread) useGuestChatStore.getState().dispose(activeThread);
      threadIdRef.current = "";
    };
    // 仅随 storeId 重新初始化：boot 内部依赖 ref/storeId，不放进依赖数组，避免每次渲染重建连接
  }, [storeId]);

  const retryInit = useCallback(async () => {
    if (threadIdRef.current) useGuestChatStore.getState().dispose(threadIdRef.current);
    threadIdRef.current = "";
    setThreadId("");
    setController(null);
    await boot(true);
  }, [boot, threadId]);

  const snapshot = useGuestChatStore((state) =>
    threadId ? selectGuestChatSnapshot(state, threadId) : EMPTY_SNAPSHOT,
  );
  return { threadId, controller, snapshot, initializing, initError, retryInit };
}
