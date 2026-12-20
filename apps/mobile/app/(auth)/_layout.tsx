import { Redirect, Stack } from "expo-router";

import { useSessionStore } from "@/src/core/auth/session.store";
import { mustChangePassword } from "@/src/core/permissions/access";

/**
 * 未登录区（登录 / 强制改密）。
 * 已登录且不需要改密的人进到这里直接弹回首页——避免"返回键回到登录页"这种倒退。
 */
export default function AuthLayout() {
  const status = useSessionStore((state) => state.status);
  const user = useSessionStore((state) => state.user);

  if (status === "authenticated" && !mustChangePassword(user)) {
    return <Redirect href="/" />;
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}
