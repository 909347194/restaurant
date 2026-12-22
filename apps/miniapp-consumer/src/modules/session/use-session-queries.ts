import { useEffect, useMemo, useRef, useState } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDidShow } from "@tarojs/taro";

import {
  CONSUMER_QUERY_TIMING,
  consumerQueryKeys,
  createConsumerQueryOptions,
  isCredentialExpired,
  isSessionOrderable,
} from "@restaurant/consumer-core";

import {
  useSessionRealtime,
  type SessionRealtimeEvent,
} from "@/modules/session/use-session-realtime";

import { consumerApi } from "@/shared/api";

import { useGuestStore, type GuestCredential } from "@/shared/stores/guest";

export interface GuestSessionState {
  credential: GuestCredential | null;
  token: string;
  hydrated: boolean;
}

/**
 * 读取某个桌会话的游客凭据：
 * - 页面首次进入先从本地存储 hydrate（兼容刷新/小程序被杀后重进 URL 场景）；
 * - 过期由 store.load 自动清理；有效凭据保存在 store，供同会话多页面共享。
 */
export function useGuestSession(sessionId: string): GuestSessionState {
  const credential = useGuestStore((state) =>
    sessionId ? state.credentials[sessionId] : undefined,
  );
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(false);
    if (!sessionId) {
      setHydrated(true);
      return;
    }
    const existing = useGuestStore.getState().credentials[sessionId];
    if (existing) {
      if (isCredentialExpired(existing.expiresAt)) {
        useGuestStore.getState().remove(sessionId);
      }
    } else {
      useGuestStore.getState().load(sessionId);
    }
    setHydrated(true);
  }, [sessionId]);

  // 过期凭据在本次渲染就视为无效，避免首屏用过期令牌发请求触发全局 401
  const validCredential =
    credential && !isCredentialExpired(credential.expiresAt) ? credential : null;
  return {
    credential: validCredential,
    token: validCredential?.sessionToken ?? "",
    hydrated,
  };
}

/**
 * 桌会话三件套查询（session / menu / cart）：
 * 直接复用 consumer-core 的 query key、queryFn、staleTime 与轮询节奏（CONSUMER_QUERY_TIMING），
 * 与 H5 的 useSession 共用同一套口径，不在页面里另写数字。
 */
export interface SessionQueriesOptions {
  /** 聊天页订阅：chat 事件（新消息/关闭）与实时重连（connected） */
  onRealtimeEvent?: (event: SessionRealtimeEvent) => void;
}

export function useSessionQueries(sessionId: string, hookOptions?: SessionQueriesOptions) {
  const { credential, token, hydrated } = useGuestSession(sessionId);
  const enabled = Boolean(sessionId && token);

  const options = useMemo(
    () => createConsumerQueryOptions(consumerApi, token, sessionId),
    [token, sessionId],
  );

  const sessionQuery = useQuery({ ...options.session, enabled });
  const menuQuery = useQuery({ ...options.menu, enabled });
  const cartQuery = useQuery({ ...options.cart, enabled });
  const realtimeStatus = useSessionRealtime(
    sessionId,
    token,
    credential?.guestId ?? null,
    hookOptions?.onRealtimeEvent,
  );

  const session = sessionQuery.data ?? null;
  const orderable = session ? isSessionOrderable(session) : false;

  return {
    credential,
    token,
    hydrated,
    sessionQuery,
    menuQuery,
    cartQuery,
    session,
    orderable,
    realtimeStatus,
    timing: CONSUMER_QUERY_TIMING,
  };
}

/**
 * 页面重新可见（onShow）时失效当前会话全部 query：
 * 对应 H5 的 visibilitychange 刷新策略；首次 show 跳过（避免和首屏请求重复）。
 */
export function useInvalidateOnShow(sessionId: string, skipFirst = true): void {
  const queryClient = useQueryClient();
  const firstShowRef = useRef(true);

  useDidShow(() => {
    if (!sessionId) return;
    if (firstShowRef.current && skipFirst) {
      firstShowRef.current = false;
      return;
    }
    void queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
  });
}