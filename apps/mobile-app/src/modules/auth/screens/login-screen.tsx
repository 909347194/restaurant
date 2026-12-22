import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { LogIn } from "lucide-react-native";
import { loginSchema } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { BrandMark } from "@/src/core/ui/brand-mark";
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
 * 登录页（员工工号 + 密码）· 视觉参考霸王茶姬 / 星巴克启动页：
 * 上半屏深绿品牌区（品牌标 + 门店宝 + 一句话说明），下半屏米白圆角表单页（Sheet）承接输入。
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
    <Screen edges={["top", "bottom", "left", "right"]} className="bg-background">
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          className="bg-background flex-1"
          contentContainerStyle={{ flexGrow: 1 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* 品牌区（紧凑）：图标 + 名称 + 一行说明 */}
          <View className="items-center px-6 pb-6 pt-12">
            <BrandMark size={58} tone="solid" />
            <Text className="text-foreground mt-4 text-[26px] font-bold tracking-[2px]">
              门店宝
            </Text>
            <Text className="text-muted-foreground mt-1.5 text-[13px]">
              员工登录 · 工号 11 位数字
            </Text>
          </View>

          {/* 表单 */}
          <View className="flex-1 px-5 pb-8 pt-1">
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
                <Text className="text-muted-foreground text-[12px]">
                  {EXPIRED_HINT[expiredReason]}
                </Text>
              ) : null}

              <InlineError message={error} />

              <Button
                size="lg"
                disabled={submitting}
                onPress={() => void handleSubmit()}
                className="mt-2"
              >
                <Icon as={LogIn} size={18} className="text-primary-foreground" />
                <Text className="text-[15px] font-semibold">{submitting ? "登录中…" : "登录"}</Text>
              </Button>
            </View>

            <Text className="text-muted-foreground mt-8 text-center text-[12px] leading-5">
              仅供本店在职员工使用。账号由店长或总部开通，密码请勿转借他人；
              {"\n"}首次登录会要求修改初始密码。
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
