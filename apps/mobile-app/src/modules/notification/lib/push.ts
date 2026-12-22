/**
 * 远程推送（Expo Push）客户端编排。
 *
 * 现实约束（决定这里每一步都要「安全跳过」而不是报错）：
 * - 推送依赖 EAS 项目 ID（extra.eas.projectId）与支持远程推送的 Dev Build / 正式包；
 *   Expo Go、Web、未配置 EAS_PROJECT_ID 时拿不到令牌 → 跳过，站内通知（通知中心 + 铃铛角标）照常可用；
 * - 权限只在「还没问过」时申请一次；用户明确拒绝后不再反复弹窗，引导去系统设置；
 * - 令牌注册失败绝不影响登录：推送是增强通道，不是登录前提；
 * - 退出登录 / 会话失效时尽量注销本机令牌，避免下一班人拿到上一班人的推送；
 *   注销失败也不阻塞登出（服务端同一 token 换人注册时归属会转到新员工）。
 */
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { logger } from "@/src/core/config/env";
import { queryClient } from "@/src/core/query/client";
import { notificationApi, notificationKeys } from "../api";
import { resolveNotificationRoute } from "./notification-view";

/** 已注册成功的「用户 + 令牌」指纹：同一账号重复 sync 不重复打接口；换账号会重新注册（归属转到新员工） */
let registeredKey: string | null = null;
let registeredToken: string | null = null;
let handlerConfigured = false;
let navigationBound = false;

function resolveProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  const id = extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? null;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

/** 前台收到推送时也展示横幅并进通知中心列表（声音/角标关闭：站内未读角标由自己维护，避免双计数） */
export function configureNotificationHandler(): void {
  if (handlerConfigured || Platform.OS === "web") return;
  handlerConfigured = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

function platformTag(): "ios" | "android" | "unknown" {
  if (Platform.OS === "ios") return "ios";
  if (Platform.OS === "android") return "android";
  return "unknown";
}

/** 登录后 / 冷启动已登录时调用：申请权限 → 取 ExpoPushToken → 上报服务端。幂等、永不抛出 */
export async function syncPushToken(userId: string): Promise<void> {
  if (Platform.OS === "web") return;
  const projectId = resolveProjectId();
  if (!projectId) {
    logger.debug("未配置 EAS 项目 ID，跳过远程推送注册（站内通知不受影响）");
    return;
  }
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "通知",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    const current = await Notifications.getPermissionsAsync();
    let status = current.status;
    if (status !== "granted") {
      // 只问一次：用户已明确拒绝就不再弹窗（再弹会被系统静默忽略，也打扰人）
      if (!current.canAskAgain) return;
      const asked = await Notifications.requestPermissionsAsync();
      status = asked.status;
    }
    if (status !== "granted") return;

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!token) return;
    const key = `${userId}:${token}`;
    if (registeredKey === key) return;
    await notificationApi.registerDevice({ token, platform: platformTag() });
    registeredKey = key;
    registeredToken = token;
  } catch (error) {
    // Expo Go / 模拟器 / 网络异常都会走到这里：只记日志，绝不打断登录流程
    logger.warn("远程推送令牌注册失败（忽略，站内通知不受影响）", String(error));
  }
}

/** 退出登录 / 会话失效前调用：注销本机令牌。幂等、永不抛出 */
export async function clearPushToken(): Promise<void> {
  const token = registeredToken;
  registeredKey = null;
  registeredToken = null;
  if (!token) return;
  try {
    await notificationApi.unregisterDevice(token);
  } catch (error) {
    logger.warn("远程推送令牌注销失败（忽略）", String(error));
  }
}

/** 仅清本地指纹（会话已失效、无法再调注销接口时用） */
export function resetPushTokenState(): void {
  registeredKey = null;
  registeredToken = null;
}

/**
 * 绑定推送交互（根布局启动时调一次）：
 * - 点系统通知 → 按 data.route 白名单跳转到对应页面，并刷新通知缓存；
 * - 前台收到推送 → 刷新通知缓存（铃铛角标与列表立即反映）。
 * 冷启动时若 App 是被点通知拉起的，getLastNotificationResponseAsync 会补发那一次点击。
 */
export function bindNotificationNavigation(navigate: (route: string) => void): void {
  if (navigationBound || Platform.OS === "web") return;
  navigationBound = true;
  configureNotificationHandler();

  const handleResponse = (response: Notifications.NotificationResponse | null): void => {
    if (!response) return;
    void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    const data = response.notification.request.content.data as Record<string, unknown> | undefined;
    const route = resolveNotificationRoute(data);
    if (route) navigate(route);
  };

  Notifications.addNotificationResponseReceivedListener(handleResponse);
  Notifications.addNotificationReceivedListener(() => {
    void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
  });
  void Notifications.getLastNotificationResponseAsync()
    .then(handleResponse)
    .catch(() => undefined);
}
