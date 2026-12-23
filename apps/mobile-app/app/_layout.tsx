import "../global.css";

import { useEffect } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { PortalHost } from "@rn-primitives/portal";
import { QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "expo-router/react-navigation";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useColorScheme } from "@/hooks/use-color-scheme";
import { NAV_THEME } from "@/lib/theme";
import { initializeApp } from "@/src/core/bootstrap";
import { useSessionStore } from "@/src/core/auth/session.store";
import { queryClient } from "@/src/core/query/client";
import { RouteErrorBoundary } from "@/src/core/ui/route-error-boundary";

/**
 * 任何一屏渲染出错都留在这个兜底页，不出现白屏（路由级 ErrorBoundary，由 Expo Router 渲染）。
 * 边界挂在根路由：覆盖 (auth)、(app) 与全部二级页面。
 */
export { RouteErrorBoundary as ErrorBoundary };

// 启动图常驻，直到确认完登录态（否则会先闪一下登录页再跳工作台）
void SplashScreen.preventAutoHideAsync();

/**
 * 根布局：只做「装配」，不放业务。
 * provider 顺序有依赖：Query → 手势 → 安全区 → 导航主题，PortalHost 必须是最后一个子节点。
 */
export default function RootLayout() {
  const colorScheme = useColorScheme();
  const status = useSessionStore((state) => state.status);

  useEffect(() => {
    void initializeApp();
  }, []);

  useEffect(() => {
    if (status !== "booting") void SplashScreen.hideAsync();
  }, [status]);

  return (
    <QueryClientProvider client={queryClient}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <ThemeProvider value={NAV_THEME[colorScheme]}>
            <StatusBar style={colorScheme === "dark" ? "light" : "dark"} />
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="(auth)" />
              <Stack.Screen name="(app)" />
              <Stack.Screen name="change-password" />
              <Stack.Screen name="+not-found" />
            </Stack>
            <PortalHost />
          </ThemeProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </QueryClientProvider>
  );
}
