import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react-native";
import { View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { deltaRate, formatDelta } from "../lib/store-stats";

/**
 * 环比徽标。
 *
 * 口径：与「上一个等长区间」比较（近 7 天对上一个 7 天），上期为 0 时显示「—」而不是编一个 +100%。
 * 两种底：默认浅底（卡片里用）；onDark（绿色主卡上用半透明白）。
 */
export function DeltaBadge({
  current,
  previous,
  onDark = false,
  className,
}: {
  current: number;
  previous: number | null;
  onDark?: boolean;
  className?: string;
}) {
  const delta = formatDelta(deltaRate(current, previous ?? 0));
  const Icon_ = delta.tone === "up" ? ArrowUpRight : delta.tone === "down" ? ArrowDownRight : Minus;

  if (onDark) {
    return (
      <View
        className={cn(
          "flex-row items-center gap-0.5 rounded-full bg-white/20 px-1.5 py-0.5",
          className,
        )}
      >
        <Icon as={Icon_} size={10} className="text-primary-foreground" />
        <Text className="text-primary-foreground text-[10px] font-semibold">{delta.text}</Text>
      </View>
    );
  }

  return (
    <View
      className={cn(
        "flex-row items-center gap-0.5 rounded-full px-1.5 py-0.5",
        delta.tone === "up"
          ? "bg-primary/12"
          : delta.tone === "down"
            ? "bg-destructive/10"
            : "bg-muted",
        className,
      )}
    >
      <Icon
        as={Icon_}
        size={10}
        className={
          delta.tone === "up"
            ? "text-primary"
            : delta.tone === "down"
              ? "text-destructive"
              : "text-muted-foreground"
        }
      />
      <Text
        className={cn(
          "text-[10px] font-semibold",
          delta.tone === "up"
            ? "text-primary"
            : delta.tone === "down"
              ? "text-destructive"
              : "text-muted-foreground",
        )}
      >
        {delta.text}
      </Text>
    </View>
  );
}
