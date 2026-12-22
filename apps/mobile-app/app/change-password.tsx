import { Redirect } from "expo-router";

import { ChangePasswordScreen } from "@/src/modules/auth/screens/change-password-screen";
import { useSessionStore } from "@/src/core/auth/session.store";

/**
 * 修改密码（独立于未登录 / 已登录两个路由组，放根 Stack）。
 *
 * 为什么不在 (auth) 组里：那个组的守卫会把「已登录且不需要强制改密」的人弹回首页，
 * 于是「我的 → 修改密码」刚点进去就被弹回来，根本改不了密码。
 * 改密同时服务两种入口：强制改密（首次登录/被重置后，由 (app) 守卫重定向过来）
 * 与 主动改密（我的 → 修改密码），所以只放一份、只认登录态，不隶属任何一侧的守卫。
 * 未登录直接访问时退回登录页；这里只做交互层守卫，真正的校验在后端 /auth/change-password。
 */
export default function ChangePasswordRoute() {
  const status = useSessionStore((state) => state.status);
  if (status !== "authenticated") return <Redirect href="/login" />;
  return <ChangePasswordScreen />;
}
