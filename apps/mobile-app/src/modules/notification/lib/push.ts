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

import { useSessionStore } from "@/src/core/auth/session.store";
import { logger } from "@/src/core/config/env";
import { queryClient } from "@/src/core/query/client";
import { announcementKeys } from "@/src/modules/announcement/api";
import { getActiveGuestChatSession } from "@/src/modules/guest-chat/lib/active-session";
import { guestChatKeys } from "@/src/modules/guest-chat/api";
import { newMessageTap } from "./feedback";
import { notificationApi, notificationKeys } from "../api";
import { resolveNotificationRoute } from "./notification-view";

/** 已注册成功的「用户 + 令牌」指纹：同一账号重复 sync 不重复打接口；换账号会重新注册（归属转到新员工） */
let registeredKey: string | null = null;
let registeredToken: string | null = null;
let handlerConfigured = false;
let navigationBound = false;

/**
 * 与后端 `ANDROID_NOTIFICATION_CHANNEL_ID` / `ANDROID_NOTICE_CHANNEL_ID` 同一契约（改动须两端同步）：
 * - work「排班与考勤」：有声（App 自带轻提示音 gentle_chime.wav）+ 短震，不 heads-up；
 * - notice「公告」：静默（无声、不震动），只进通知栏 / 通知中心。
 * 两个渠道必须在取 token 之前建好：Expo 文档明确 channelId 指向设备上不存在的渠道时通知不会被展示。
 */
export const WORK_CHANNEL_ID = "work";
export const NOTICE_CHANNEL_ID = "notice";
/** 顾客接待推送渠道：高重要性 + 独立提示音 + 强震动（与后端 ANDROID_GUEST_CHAT_CHANNEL_ID 一致） */
export const GUEST_CHAT_CHANNEL_ID = "guest_chat";

/** App 自带轻提示音文件名（app.config.ts 的 expo-notifications 插件 sounds 打进包；与后端 PUSH_SOUND_FILE 一致） */
export const APP_SOUND_FILE = "gentle_chime.wav";
/** 顾客接待提示音文件名（与后端 GUEST_CHAT_PUSH_SOUND_FILE 一致） */
export const GUEST_CHAT_SOUND_FILE = "guest_chat_alert.wav";

/** 公告类推送：静默送达（不响铃不震动）——与后端推送策略同一口径 */
function isSilentNotification(notification: Notifications.Notification): boolean {
  const data = notification.request.content.data as Record<string, unknown> | undefined;
  return data?.type === "ANNOUNCEMENT_PUBLISHED";
}

/** 前台正停留在该顾客会话页：只更新消息流并自动标已读，不弹横幅/不响铃 */
function isActiveGuestChatNotification(notification: Notifications.Notification): boolean {
  const data = notification.request.content.data as Record<string, unknown> | undefined;
  if (data?.type !== "GUEST_CHAT_WAITING") return false;
  const sessionId = typeof data.sessionId === "string" ? data.sessionId : null;
  return Boolean(sessionId && getActiveGuestChatSession() === sessionId);
}

/**
 * 冷启动深链暂存：点击通知拉起 App 时，启动流程还在确认登录态（booting / 服务不可用 / 未登录），
 * 此时直接 push 会被路由守卫吞掉。这里先存下路由，等业务栈真正可进入后再由业务区布局取走。
 */
let pendingRoute: string | null = null;

/** 取出并清空冷启动暂存的通知路由（业务区布局在「已登录且无需强制改密」时调用一次） */
export function consumePendingNotificationRoute(): string | null {
  const route = pendingRoute;
  pendingRoute = null;
  return route;
}

/** 最近一次收到「有声系统通知」（前台横幅/点击）的时刻：用于让 App 内轻触感不重复振 */
let lastSystemAlertAt = 0;

/** 5 秒内刚有过有声系统提示（系统已响铃/震动/横幅），App 内不再叠加轻触感 */
export function hasRecentSystemAlert(windowMs = 5_000): boolean {
  return Date.now() - lastSystemAlertAt < windowMs;
}

function resolveProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  const id = extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? null;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

/**
 * 前台收到推送：展示横幅（与后台/锁屏一致，不静默丢提示），是否出声由通知类型决定：
 * - 排班 / 考勤：出声（App 自带轻提示音）+ 横幅；
 * - 公告：静默横幅（不响不震）。
 * 不设桌面角标：未读数由 App 内铃铛角标 + 通知中心统一维护，避免双口径；
 * 声音是否真的响由系统静音开关 / 专注模式决定，App 不绕过。
 */
export function configureNotificationHandler(): void {
  if (handlerConfigured || Platform.OS === "web") return;
  handlerConfigured = true;
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const inCurrentThread = isActiveGuestChatNotification(notification);
      return {
        shouldShowBanner: !inCurrentThread,
        shouldShowList: !inCurrentThread,
        shouldPlaySound: !inCurrentThread && !isSilentNotification(notification),
        shouldSetBadge: false,
      };
    },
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
      // 渠道 id 建过即不可再改配置（Android 限制），重复用相同配置创建是空操作。
      // ① 排班与考勤：DEFAULT（有声、进通知栏、不 heads-up 打断）+ App 自带轻提示音 + 单次短震
      await Notifications.setNotificationChannelAsync(WORK_CHANNEL_ID, {
        name: "排班与考勤",
        importance: Notifications.AndroidImportance.DEFAULT,
        sound: APP_SOUND_FILE,
        vibrationPattern: [0, 180],
        enableVibrate: true,
        enableLights: false,
        showBadge: false,
      });
      // ② 公告：LOW（无声、不震动，只进通知栏/通知中心）——低打扰，用户可在系统设置里单独开关
      await Notifications.setNotificationChannelAsync(NOTICE_CHANNEL_ID, {
        name: "公告",
        importance: Notifications.AndroidImportance.LOW,
        sound: null,
        enableVibrate: false,
        enableLights: false,
        showBadge: false,
      });
      // ③ 顾客接待：HIGH（heads-up 横幅）+ 独立提示音 + 强震动（与后端 guest_chat 渠道一致）
      await Notifications.setNotificationChannelAsync(GUEST_CHAT_CHANNEL_ID, {
        name: "顾客接待",
        importance: Notifications.AndroidImportance.HIGH,
        sound: GUEST_CHAT_SOUND_FILE,
        vibrationPattern: [0, 250, 120, 250],
        enableVibrate: true,
        enableLights: true,
        lightColor: "#089151",
        showBadge: false,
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
    if (!isSilentNotification(response.notification)) lastSystemAlertAt = Date.now();
    void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    void queryClient.invalidateQueries({ queryKey: announcementKeys.all });
    const data = response.notification.request.content.data as Record<string, unknown> | undefined;
    if (data?.type === "GUEST_CHAT_WAITING") {
      void queryClient.invalidateQueries({ queryKey: guestChatKeys.all });
    }
    const route = resolveNotificationRoute(data);
    if (!route) return;
    // 已登录且业务栈可进入 → 直接跳；还在启动确认 / 登录页 → 暂存，进入业务区后补跳
    if (useSessionStore.getState().status === "authenticated") {
      navigate(route);
    } else {
      pendingRoute = route;
    }
  };

  Notifications.addNotificationResponseReceivedListener(handleResponse);
  let lastGuestHapticAt = 0;
  Notifications.addNotificationReceivedListener((notification) => {
    const data = notification.request.content.data as Record<string, unknown> | undefined;
    // 顾客接待：消息流/overview 立即重拉；不在当前会话页时叠加一次强震动（系统提示音之外再给触感）
    if (data?.type === "GUEST_CHAT_WAITING") {
      void queryClient.invalidateQueries({ queryKey: guestChatKeys.all });
      const sessionId = typeof data.sessionId === "string" ? data.sessionId : null;
      const inCurrent = Boolean(sessionId && getActiveGuestChatSession() === sessionId);
      if (!inCurrent) {
        lastSystemAlertAt = Date.now();
        if (Date.now() - lastGuestHapticAt >= 3_000) {
          lastGuestHapticAt = Date.now();
          newMessageTap();
        }
      }
      return;
    }
    // 只有有声通知才记为「系统已提示」；公告是静默横幅，App 内新公告仍可给一次轻触感
    if (!isSilentNotification(notification)) lastSystemAlertAt = Date.now();
    void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    void queryClient.invalidateQueries({ queryKey: announcementKeys.all });
  });
  // 冷启动若由点通知拉起：补跳一次并立即清理最后响应，避免之后每次冷启动重复跳到旧页面
  void Notifications.getLastNotificationResponseAsync()
    .then((response) => {
      if (!response) return;
      handleResponse(response);
      return Notifications.clearLastNotificationResponseAsync();
    })
    .catch(() => undefined);
}
