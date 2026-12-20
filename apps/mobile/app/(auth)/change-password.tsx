import { Redirect } from "expo-router";

import { ChangePasswordScreen } from "@/src/modules/auth/screens/change-password-screen";
import { useSessionStore } from "@/src/core/auth/session.store";

/** 改密属于已登录能力；未登录（例如推送深链直达）先回登录页 */
export default function ChangePasswordRoute() {
  const status = useSessionStore((state) => state.status);
  if (status !== "authenticated") return <Redirect href="/login" />;
  return <ChangePasswordScreen />;
}
