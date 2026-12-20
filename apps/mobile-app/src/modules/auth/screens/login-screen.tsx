import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { LogIn, UtensilsCrossed } from "lucide-react-native";
import { loginSchema } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Screen } from "@/src/core/ui/screen";
import { Field } from "@/src/core/ui/field";
import { InlineError } from "@/src/core/ui/inline-error";
import { useSessionStore } from "@/src/core/auth/session.store";
import { signIn } from "@/src/core/auth/session.actions";
import { pickFieldErrors } from "@/src/shared/forms/validation";

const EXPIRED_HINT: Record<"expired" | "invalid", string> = {
  expired: "登录已过期，请重新登录",
  invalid: "登录状态已失效，请重新登录",
};

/**
 * 登录页（员工工号 + 密码）。
 *
 * 只做两件事：本地校验（与后端同一份 loginSchema）与调 signIn。
 * 不做"记住密码"——共享设备上保存密码是事故源；登录态本身由 refresh Cookie 维持。
 */
export function LoginScreen() {
  const submitting = useSessionStore((state) => state.submitting);
  const error = useSessionStore((state) => state.error);
  const expiredReason = useSessionStore((state) => state.expiredReason);

  const [employeeNo, setEmployeeNo] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function handleSubmit(): Promise<void> {
    const parsed = loginSchema.safeParse({ employeeNo: employeeNo.trim(), password });
    if (!parsed.success) {
      setFieldErrors(pickFieldErrors(parsed.error));
      return;
    }
    setFieldErrors({});
    const ok = await signIn(parsed.data);
    if (ok) router.replace("/");
  }

  return (
    <Screen edges={["top", "bottom", "left", "right"]}>
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, justifyContent: "center", paddingHorizontal: 24, paddingBottom: 32 }}
          keyboardShouldPersistTaps="handled"
        >
          <View className="mb-9 items-center">
            <View className="bg-primary mb-5 h-16 w-16 items-center justify-center rounded-2xl">
              <Icon as={UtensilsCrossed} size={30} className="text-primary-foreground" />
            </View>
            <Text variant="h2" className="border-0 pb-0 text-center">
              门店宝
            </Text>
            <Text variant="muted" className="mt-2 text-center">
              员工登录 · 工号 11 位数字
            </Text>
          </View>

          <View className="gap-4">
            <Field
              label="工号"
              value={employeeNo}
              onChangeText={setEmployeeNo}
              placeholder="请输入 11 位工号"
              keyboardType="number-pad"
              maxLength={11}
              autoComplete="username"
              error={fieldErrors.employeeNo}
              returnKeyType="next"
            />
            <Field
              label="密码"
              value={password}
              onChangeText={setPassword}
              placeholder="请输入密码"
              secureTextEntry
              autoComplete="password"
              error={fieldErrors.password}
              onSubmitEditing={() => void handleSubmit()}
              returnKeyType="go"
            />

            {expiredReason ? (
              <Text variant="muted" className="text-xs">
                {EXPIRED_HINT[expiredReason]}
              </Text>
            ) : null}

            <InlineError message={error} />

            <Button size="lg" disabled={submitting} onPress={() => void handleSubmit()} className="mt-1">
              <Icon as={LogIn} size={18} className="text-primary-foreground" />
              <Text>{submitting ? "登录中…" : "登录"}</Text>
            </Button>
          </View>

          <Text variant="muted" className="mt-10 text-center text-xs leading-5">
            仅供本店在职员工使用。账号由店长或总部开通，密码请勿转借他人；
            {"\n"}首次登录会要求修改初始密码。
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
