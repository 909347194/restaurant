import { View } from "react-native";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/** 键值行（个人信息、统计卡片内的一行）：左标签右值，长值自动换行 */
export function InfoRow({
  label,
  value,
  className,
}: {
  label: string;
  value: string | null | undefined;
  className?: string;
}) {
  return (
    <View className={cn("flex-row items-start justify-between gap-6 py-2.5", className)}>
      <Text variant="muted" className="shrink-0">
        {label}
      </Text>
      <Text className="flex-1 text-right text-sm font-medium">{value && value.trim() ? value : "—"}</Text>
    </View>
  );
}
