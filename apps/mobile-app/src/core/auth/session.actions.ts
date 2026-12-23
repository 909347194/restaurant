import type { ChangePasswordInput, LoginInput } from "@restaurant/shared";
import { queryClient } from "../query/client";
import { logger } from "../config/env";
import { toApiError, readableMessage } from "../http/errors";
import { clearAccessToken, loadAccessToken, saveAccessToken } from "./token-store";
import { changePasswordRequest, fetchMe, loginRequest, logoutRequest } from "./auth.api";
import { initialSessionState, useSessionStore, type SessionState } from "./session.store";
import { clearPushToken, resetPushTokenState, syncPushToken } from "@/src/modules/notification/lib/push";
import { clearAllChatDrafts } from "@/src/modules/chat/lib/draft-store";
import { clearChatImageCache } from "@/src/modules/chat/lib/image-cache";

function setState(patch: Partial<SessionState>): void {
  useSessionStore.setState(patch);
}

/**
 * 冷启动：确认登录态。
 * 顺序刻意是「先问服务端」而不是「先看本地有没有令牌」——refresh token 在 HttpOnly Cookie 里，
 * 本地没有 access token 也可能仍然有效（比如被系统清理了 Keychain 但 Cookie 还在）。
 */
export async function bootstrapSession(): Promise<void> {
  setState({ status: "booting", error: null });
  await loadAccessToken();

  try {
    const user = await fetchMe();
    setState({ status: "authenticated", user, expiredReason: null, error: null });
    // 已登录：补一次推送令牌注册（权限可能上次没给、令牌可能轮换）；失败静默，不阻塞启动
    void syncPushToken(user.id);
  } catch (error) {
    const apiError = toApiError(error);
    if (apiError.isUnauthorized) {
      await clearAccessToken();
      setState({ status: "unauthenticated", user: null });
      return;
    }
    // 网络/服务端故障：保留令牌，交给用户重试，不主动登出
    logger.warn("冷启动确认登录态失败（非鉴权原因）", apiError.message);
    setState({ status: "unavailable", error: readableMessage(apiError) });
  }
}

export async function signIn(input: LoginInput): Promise<boolean> {
  setState({ submitting: true, error: null });
  try {
    // 登录来源固定上报 mobile-app：后端据此把该会话的写操作来源端记为「员工 App」
    const result = await loginRequest({ ...input, client: "mobile-app" });
    await saveAccessToken(result.accessToken);
    queryClient.clear();
    setState({
      submitting: false,
      status: "authenticated",
      user: result.user,
      expiredReason: null,
      error: null,
    });
    // 登录成功后申请权限并上报推送令牌（Expo Go / Web / 未配置 EAS 项目时安全跳过）
    void syncPushToken(result.user.id);
    return true;
  } catch (error) {
    setState({ submitting: false, error: readableMessage(error) });
    return false;
  }
}

export async function signOut(): Promise<void> {
  // 先注销本机推送令牌（还带着登录态时才能调），再登出：避免下一班人收到上一班人的推送
  await clearPushToken();
  try {
    await logoutRequest();
  } catch (error) {
    // 登出是本地强一致动作：服务端失败也必须清干净，否则共享设备会残留上一班人的登录态
    logger.warn("登出接口失败，仍执行本地清理", readableMessage(error));
  }
  await clearAccessToken();
  await clearAllChatDrafts();
  void clearChatImageCache();
  queryClient.clear();
  useSessionStore.setState({ ...initialSessionState, status: "unauthenticated" });
}

/** 刷新当前用户（权限变更、改密后需要新的 mustChangePassword / permissions） */
export async function reloadProfile(): Promise<void> {
  try {
    const user = await fetchMe();
    setState({ status: "authenticated", user });
  } catch (error) {
    if (toApiError(error).isUnauthorized) {
      await handleSessionExpired("expired");
    }
  }
}

export async function submitPasswordChange(input: ChangePasswordInput): Promise<boolean> {
  setState({ submitting: true, error: null });
  try {
    await changePasswordRequest(input);
    setState({ submitting: false });
    await reloadProfile();
    return true;
  } catch (error) {
    setState({ submitting: false, error: readableMessage(error) });
    return false;
  }
}

/** 由 HTTP 层在「刷新也救不回来」时回调：清令牌、清缓存、回登录页 */
export async function handleSessionExpired(reason: "expired" | "invalid" = "expired"): Promise<void> {
  resetPushTokenState();
  await clearAccessToken();
  await clearAllChatDrafts();
  void clearChatImageCache();
  queryClient.clear();
  useSessionStore.setState({
    ...initialSessionState,
    status: "unauthenticated",
    expiredReason: reason,
  });
}
