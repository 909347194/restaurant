import type { ReactNode } from "react";

import { Text, View } from "@tarojs/components";

import { cn } from "../../lib/utils";
import { Button } from "./button";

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

/** 空态 / 错误态共用视图；与小程序原 states.tsx 视觉一致，按钮复用 Button */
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
    <View className={cn("flex flex-col items-center px-6 py-14 text-center", className)}>
      <View className="flex h-16 w-16 items-center justify-center rounded-full bg-secondary text-[48rpx] text-muted-foreground">
        {typeof icon === "string" || typeof icon === "number" ? <Text>{icon}</Text> : icon}
      </View>
      <Text className="mt-4 text-[32rpx] font-semibold text-foreground">{title}</Text>
      {description ? (
        <Text className="mt-1.5 text-[26rpx] leading-relaxed text-muted-foreground">{description}</Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button className="mt-6" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
      {secondaryLabel && onSecondary ? (
        <Button className="mt-3" variant="outline" size="sm" onClick={onSecondary}>
          {secondaryLabel}
        </Button>
      ) : null}
    </View>
  );
}
