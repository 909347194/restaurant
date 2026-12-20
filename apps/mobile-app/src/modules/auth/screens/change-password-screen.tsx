import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { KeyRound } from "lucide-react-native";
import { changePasswordSchema } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Field } from "@/src/core/ui/field";
import { InlineError } from "@/src/core/ui/inline-error";
import { Screen } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { submitPasswordChange } from "@/src/core/auth/session.actions";
import { useSessionStore } from "@/src/core/auth/session.store";
import { mustChangePassword } from "@/src/core/permissions/access";
import { pickFieldErrors } from "@/src/shared/forms/validation";

/**
 * 修改密码。
 *
 * 与后端 changePasswordSchema 同一份规则（8-64 位、字母+数字、可见字符）。
 * 强制改密态（首次登录/被重置后）下不允许返回上一页——此时除改密与登出外，
 * 后端会以 PASSWORD_CHANGE_REQUIRED 拒绝一切业务接口，返回也没有可用页面。
 */
export function ChangePasswordScreen() {
  const submitting = useSessionStore((state) => state.submitting);
  const error = useSessionStore((state) => state.error);
  const user = useSessionStore((state) => state.user);
  const forced = mustChangePassword(user);

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function handleSubmit(): Promise<void> {
    const parsed = changePasswordSchema.safeParse({ oldPassword, newPassword });
    const errors = parsed.success ? {} : pickFieldErrors(parsed.error);
    if (confirmPassword !== newPassword) {
      errors.confirmPassword = "两次输入的新密码不一致";
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    const ok = await submitPasswordChange({ oldPassword, newPassword });
    if (!ok) return;

    if (forced) router.replace("/");
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  return (
    <Screen>
      <ScreenHeader
        title={forced ? "设置新密码" : "修改密码"}
        description={forced ? "首次登录需修改初始密码后才能使用其他功能" : "修改后当前设备无需重新登录"}
        showBack={!forced}
      />
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
          <View className="gap-4">
            <Field
              label="当前密码"
              value={oldPassword}
              onChangeText={setOldPassword}
              placeholder={forced ? "请输入初始密码" : "请输入当前密码"}
              secureTextEntry
              autoComplete="password"
              error={fieldErrors.oldPassword}
            />
            <Field
              label="新密码"
              value={newPassword}
              onChangeText={setNewPassword}
              placeholder="8-64 位，需同时包含字母和数字"
              secureTextEntry
              autoComplete="new-password"
              error={fieldErrors.newPassword}
              hint="不可与初始密码相同；仅限可见字符"
            />
            <Field
              label="确认新密码"
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder="再输入一次新密码"
              secureTextEntry
              autoComplete="new-password"
              error={fieldErrors.confirmPassword}
              onSubmitEditing={() => void handleSubmit()}
              returnKeyType="go"
            />

            <InlineError message={error} />

            <Button size="lg" disabled={submitting} onPress={() => void handleSubmit()}>
              <Icon as={KeyRound} size={18} className="text-primary-foreground" />
              <Text>{submitting ? "提交中…" : "确认修改"}</Text>
            </Button>

            {forced ? (
              <Text variant="muted" className="text-center text-xs leading-5">
                如需退出，请联系店长或管理员。
              </Text>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
