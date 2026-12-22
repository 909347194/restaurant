import { ChevronRight } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { LucideIcon } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/**
 * 分组列表（微信「我」/ 京东「我的」的经典结构，按新视觉改版）。
 *
 * 组标题写在卡片外上方（小字、灰、左对齐）；行内图标统一收进 36pt 圆角小方块（浅米底 + 品牌绿图标），
 * 让每一行左侧有稳定的视觉锚点。行高一致时单手扫视最快。
 */
export function ListGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View className="mt-5">
      {title ? (
        <Text className="text-muted-foreground mb-2 ml-2 text-[13px] font-medium">{title}</Text>
      ) : null}
      <View className="border-border/70 bg-card overflow-hidden rounded-3xl border">{children}</View>
    </View>
  );
}

export interface ListRowProps {
  icon: LucideIcon;
  title: string;
  /** 右侧说明（状态、数量），可空 */
  value?: string;
  onPress?: () => void;
  /** 最后一行不画分割线 */
  last?: boolean;
  destructive?: boolean;
  right?: ReactNode;
}

export function ListRow({ icon, title, value, onPress, last, destructive, right }: ListRowProps) {
  const body = (
    <View className="flex-row items-center gap-3 px-4 py-3.5">
      <View
        className={cn(
          "h-9 w-9 items-center justify-center rounded-xl",
          destructive ? "bg-destructive/10" : "bg-primary/10",
        )}
      >
        <Icon as={icon} size={18} className={destructive ? "text-destructive" : "text-primary"} />
      </View>
      <Text className={cn("text-foreground flex-1 text-[15px] font-medium", destructive && "text-destructive")}>
        {title}
      </Text>
      {value ? <Text className="text-muted-foreground text-[13px]">{value}</Text> : null}
      {right ?? (onPress ? <Icon as={ChevronRight} size={16} className="text-muted-foreground" /> : null)}
    </View>
  );

  return (
    <View>
      {onPress ? (
        <Pressable accessibilityRole="button" onPress={onPress} className="active:bg-accent/70">
          {body}
        </Pressable>
      ) : (
        body
      )}
      {last ? null : <View className="bg-border/70 ml-[64px] h-px" />}
    </View>
  );
}
