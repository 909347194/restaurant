import { useRef, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";

import {
  consumerMemberQueryKeys,
  consumerQueryKeys,
  isCredentialExpired,
} from "@restaurant/consumer-core";

import { authAdapter } from "@/platform/auth";

import { consumerApi } from "@/shared/api";
import { PLATFORM_TEXT } from "@/shared/config/env";
import { toast } from "@/shared/lib/toast";
import { useGuestStore } from "@/shared/stores/guest";
import {
  toMemberSession,
  useMemberStore,
} from "@/shared/stores/member";

/**
 * 会员登录/登出动作（首页与「我的」共用，业务规则只写一份）：
 * - 登录：平台静默取 code → 登录接口 → 存会员态；若当前在桌会话内，接口返回带 mid 的新会话令牌，
 *   更新游客凭据但保留同一桌会话与共享购物车；随后失效本桌会话查询与会员查询。
 * - 登出：调用登出接口换取不带 mid 的会话令牌（桌会话/购物车继续有效），清会员态与会员缓存；
 *   有桌会话且接口失败时保留会员态并提示重试，避免本地已退出但会话令牌仍绑定会员。
 */
export function useMemberAuth() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<"login" | "logout" | null>(null);
  // 同步在途锁：busy 状态更新前连续点击登录/登出也只发一次请求
  const busyRef = useRef(false);

  async function login(): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy("login");
    try {
      const payload = await authAdapter.login();
      const guestState = useGuestStore.getState();
      const sessionId = guestState.currentSessionId;
      const currentCredential = sessionId ? guestState.credentials[sessionId] : null;
      const currentToken =
        currentCredential && !isCredentialExpired(currentCredential.expiresAt)
          ? currentCredential.sessionToken
          : null;

      const result = await consumerApi.login(payload, currentToken);
      useMemberStore.getState().setSession(
        toMemberSession({
          member: result.member,
          token: result.memberToken,
          expiresAt: result.memberExpiresAt,
        }),
      );

      if (sessionId && result.guestToken) {
        const existing = useGuestStore.getState().credentials[sessionId];
        useGuestStore.getState().save({
          sessionId,
          sessionToken: result.guestToken,
          // 重签只换 memberId 绑定，游客标识不变；不保留进本地凭据会导致「我加的/同桌加的」与实时提示失准
          guestId: existing?.guestId,
          expiresAt: result.guestExpiresAt ?? existing?.expiresAt,
        });
        await queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
      }
      await queryClient.invalidateQueries({ queryKey: consumerMemberQueryKeys.all() });
      toast("登录成功", "success");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : PLATFORM_TEXT.loginFailFallback);
      return false;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function logout(): Promise<boolean> {
    if (busyRef.current) return false;
    const member = useMemberStore.getState().session;
    if (!member) return true;
    busyRef.current = true;
    setBusy("logout");
    try {
      const guestState = useGuestStore.getState();
      const sessionId = guestState.currentSessionId;
      const currentCredential = sessionId ? guestState.credentials[sessionId] : null;
      const currentToken =
        currentCredential && !isCredentialExpired(currentCredential.expiresAt)
          ? currentCredential.sessionToken
          : null;

      const result = await consumerApi.logout(currentToken);
      if (sessionId && result.guestToken) {
        const existing = useGuestStore.getState().credentials[sessionId];
        useGuestStore.getState().save({
          sessionId,
          sessionToken: result.guestToken,
          guestId: existing?.guestId,
          expiresAt: result.guestExpiresAt ?? existing?.expiresAt,
        });
        await queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
      }
      useMemberStore.getState().clear();
      queryClient.removeQueries({ queryKey: consumerMemberQueryKeys.all() });
      toast("已退出登录");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "退出失败，请稍后重试");
      return false;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  return { busy, login, logout };
}
