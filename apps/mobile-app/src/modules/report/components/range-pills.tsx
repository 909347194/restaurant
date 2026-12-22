import { Pressable, View } from "react-native";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { RANGE_OPTIONS, type RangeKey } from "../lib/sales-range";

/** 区间快捷（近 7 天 / 近 30 天 / 本月 / 上月）：店长在店里是一秒切换，不做日期选择器 */
export function RangePills({
  value,
  onChange,
  className,
}: {
  value: RangeKey;
  onChange: (next: RangeKey) => void;
  className?: string;
}) {
  return (
    <View className={cn("flex-row gap-2", className)}>
      {RANGE_OPTIONS.map((option) => {
        const active = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={option.label}
            onPress={() => onChange(option.key)}
            className={cn(
              "flex-1 items-center rounded-full py-2",
              active ? "bg-primary" : "bg-muted",
            )}
          >
            <Text
              className={cn(
                "text-[12px] font-semibold",
                active ? "text-primary-foreground" : "text-muted-foreground",
              )}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
