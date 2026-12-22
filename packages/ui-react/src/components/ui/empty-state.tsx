import type { ReactNode } from "react";

import { Text, View } from "@tarojs/components";

import { cn } from "../../lib/utils";

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  className?: string;
}

/** 空态 / 错误态共用视图：纸本食单风格的印记占位 + 衬线标题 */
export function EmptyState({
  title,
  description,
  icon = "!",
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  className,
}: EmptyStateProps) {
  return (
    <View className={cn("flex flex-col items-center px-6 py-12 text-center", className)}>
      <View className="c-dish-placeholder h-[148rpx] w-[148rpx] rounded-full">
        {typeof icon === "string" || typeof icon === "number" ? (
          <Text className="c-dish-seal relative z-10 text-[52rpx]">{icon}</Text>
        ) : (
          <View className="relative z-10">{icon}</View>
        )}
      </View>
      <Text className="c-serif mt-5 text-[34rpx] leading-snug text-foreground">{title}</Text>
      {description ? (
        <Text className="mt-2.5 text-[25rpx] leading-[1.8] text-muted-foreground">{description}</Text>
      ) : null}
      {actionLabel && onAction ? (
        <View className="c-press c-btn-primary mt-6" onClick={onAction}>
          <Text>{actionLabel}</Text>
        </View>
      ) : null}
      {secondaryLabel && onSecondary ? (
        <View className="c-press c-btn-secondary mt-3" onClick={onSecondary}>
          <Text>{secondaryLabel}</Text>
        </View>
      ) : null}
    </View>
  );
}
