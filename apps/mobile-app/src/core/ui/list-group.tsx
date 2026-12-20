import { ChevronRight } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { LucideIcon } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/**
 * 分组列表（微信「我」/ 京东「我的」的经典结构）。
 *
 * 用它而不用一堆零散 Card 的原因：列表行天然支持"进入下一页"的心智（右侧箭头），
 * 且行高一致时单手扫视最快。分组标题写在组上方而不是卡片内，减少视觉噪音。
 */
export function ListGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View className="mt-4">
      {title ? (
        <Text variant="muted" className="mb-2 ml-1 text-xs">
          {title}
        </Text>
      ) : null}
      <View className="border-border bg-card overflow-hidden rounded-2xl border">{children}</View>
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
  const content = (
    <>
      <Icon as={icon} size={18} className={destructive ? "text-destructive" : "text-foreground"} />
      <Text className={cn("flex-1", destructive && "text-destructive")}>{title}</Text>
      {value ? (
        <Text variant="muted" className="text-sm">
          {value}
        </Text>
      ) : null}
      {right ?? (onPress ? <Icon as={ChevronRight} size={16} className="text-muted-foreground" /> : null)}
    </>
  );

  const body = (
    <View className="flex-row items-center gap-3 px-4 py-3.5">
      {content}
    </View>
  );

  return (
    <View>
      {onPress ? (
        <Pressable accessibilityRole="button" onPress={onPress} className="active:bg-accent">
          {body}
        </Pressable>
      ) : (
        body
      )}
      {last ? null : <View className="bg-border ml-11 h-px" />}
    </View>
  );
}
