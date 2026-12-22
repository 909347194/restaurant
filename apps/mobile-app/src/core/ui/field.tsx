import { View } from "react-native";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

export interface FieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  /** 字段级错误（来自表单校验，不是接口错误） */
  error?: string;
  hint?: string;
  secureTextEntry?: boolean;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  keyboardType?: "default" | "number-pad" | "phone-pad" | "email-address";
  maxLength?: number;
  editable?: boolean;
  autoComplete?: "username" | "password" | "new-password" | "off";
  className?: string;
  onSubmitEditing?: () => void;
  returnKeyType?: "done" | "next" | "go";
}

/**
 * 表单字段（标签 + 输入 + 字段级错误）。
 * 字段错误与接口错误分开显示：前者贴在输入框下，后者由 InlineError 统一贴在按钮上方，
 * 这样用户能分清"我填错了"还是"服务端拒绝了"。
 */
export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  error,
  hint,
  secureTextEntry,
  autoCapitalize = "none",
  keyboardType = "default",
  maxLength,
  editable = true,
  autoComplete = "off",
  className,
  onSubmitEditing,
  returnKeyType,
}: FieldProps) {
  return (
    <View className={cn("gap-1.5", className)}>
      <Label>{label}</Label>
      <Input
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        secureTextEntry={secureTextEntry}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        autoComplete={autoComplete}
        keyboardType={keyboardType}
        maxLength={maxLength}
        editable={editable}
        onSubmitEditing={onSubmitEditing}
        returnKeyType={returnKeyType}
        aria-invalid={Boolean(error)}
        className={error ? "border-destructive" : undefined}
      />
      {error ? (
        <Text className="text-destructive text-xs">{error}</Text>
      ) : hint ? (
        <Text variant="muted" className="text-xs">
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
