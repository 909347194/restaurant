import { useEffect } from "react";
import { Redirect, Stack, router } from "expo-router";

import { useSessionStore } from "@/src/core/auth/session.store";
import { bootstrapSession } from "@/src/core/auth/session.actions";
import { mustChangePassword } from "@/src/core/permissions/access";
import { BootView, UnavailableView } from "@/src/core/ui/session-gate-views";
import { GuestChatRealtimeBridge } from "@/src/modules/guest-chat/components/guest-chat-realtime-bridge";
import { EdgeSwipeBack } from "@/src/core/navigation/edge-swipe-back";
import { consumePendingNotificationRoute } from "@/src/modules/notification/lib/push";

/**
 * 已登录区的唯一守卫。
 *
 * 四种状态对应四种出口（见 core/auth/session.store.ts 的注释）：
 * booting → 启动图；unauthenticated → 登录页；unavailable → 重试页；authenticated → 业务栈。
 * 强制改密在此拦截：此时后端对一切业务接口都返回 PASSWORD_CHANGE_REQUIRED，放进来只会满屏报错。
 */
export default function AppLayout() {
  const status = useSessionStore((state) => state.status);
  const user = useSessionStore((state) => state.user);
  const error = useSessionStore((state) => state.error);
  const canEnter = status === "authenticated" && !mustChangePassword(user);

  // 冷启动被点通知拉起时，路由在启动确认期间被暂存；业务栈可进入后再补跳一次
  useEffect(() => {
    if (!canEnter) return;
    const route = consumePendingNotificationRoute();
    if (route) router.push(route as never);
  }, [canEnter]);

  if (status === "booting") return <BootView />;
  if (status === "unavailable") {
    return <UnavailableView message={error} onRetry={() => void bootstrapSession()} />;
  }
  if (status !== "authenticated") return <Redirect href="/login" />;
  if (mustChangePassword(user)) return <Redirect href="/change-password" />;

  return (
    <>
      {/* 业务栈统一动画与侧滑口径：iOS 原生边缘侧滑（带上一页视差），Android 由 EdgeSwipeBack 补左边缘侧滑 */}
      <EdgeSwipeBack>
        <Stack
          screenOptions={{
            headerShown: false,
            gestureEnabled: true,
            fullScreenGestureEnabled: false,
            animation: "slide_from_right",
          }}
        />
      </EdgeSwipeBack>
      {/* 全局顾客聊天实时桥：处理 store:guest-chat:message / closed，不渲染 UI */}
      <GuestChatRealtimeBridge />
    </>
  );
}
