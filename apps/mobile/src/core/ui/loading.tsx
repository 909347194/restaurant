import { ActivityIndicator, View } from "react-native";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/** 统一加载态：每个页面表单一律用它，避免各写一个转圈导致位置与文案不一致 */
export function LoadingState({ label = "加载中…", className }: { label?: string; className?: string }) {
  return (
    <View className={cn("items-center justify-center gap-3 py-12", className)}>
      <ActivityIndicator />
      <Text variant="muted">{label}</Text>
    </View>
  );
}
