import { UtensilsCrossed } from "lucide-react-native";
import { View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/**
 * 品牌标（门店宝）：深绿圆角方块 + 白色刀叉。
 * tone="glass" 用在深色品牌头图区（hero）里，是半透明白底；tone="solid" 用在浅底上。
 * 尺寸用像素内联，避免 className 拼接尺寸类时被 Tailwind 漏扫。
 */
export function BrandMark({
  size = 44,
  tone = "solid",
  className,
}: {
  size?: number;
  tone?: "solid" | "glass";
  className?: string;
}) {
  const radius = Math.round(size * 0.32);
  return (
    <View
      className={cn(
        "items-center justify-center",
        tone === "solid" ? "bg-primary" : "bg-primary-foreground/15",
        className,
      )}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <Icon as={UtensilsCrossed} size={Math.round(size * 0.46)} className="text-primary-foreground" />
    </View>
  );
}
