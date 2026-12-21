import { Pressable, View } from "react-native";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  key: T;
  label: string;
  /** 右上角小数字（条数/家数），可选 */
  badge?: string | number;
}

/**
 * 分段控件（2–4 项，等宽）。
 *
 * 参考 iOS 分段控件 / 抖音数据后台的"总览｜明细"：整条一个浅灰底槽，选中项是白底小卡，
 * 靠层级差表达选中，不用彩色填充——同一屏里已经有主色大卡，再填一块主色会抢焦点。
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <View className={cn("bg-muted flex-row rounded-2xl p-1", className)}>
      {options.map((option) => {
        const active = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={option.label}
            onPress={() => onChange(option.key)}
            className={cn(
              "flex-1 flex-row items-center justify-center gap-1 rounded-xl py-2",
              active ? "bg-card" : "active:bg-card/50",
            )}
          >
            <Text
              className={cn(
                "text-[12.5px]",
                active ? "text-foreground font-semibold" : "text-muted-foreground",
              )}
            >
              {option.label}
            </Text>
            {option.badge !== undefined ? (
              <View
                className={cn(
                  "rounded-full px-1.5",
                  active ? "bg-primary/12" : "bg-border/60",
                )}
              >
                <Text
                  className={cn(
                    "text-[10px] font-semibold",
                    active ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {option.badge}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
