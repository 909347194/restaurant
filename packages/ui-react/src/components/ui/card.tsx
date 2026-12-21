import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { Text, View } from "@tarojs/components";

import { cn } from "../../lib/utils";

type ViewProps = ComponentPropsWithoutRef<typeof View>;

function withText(children: ReactNode) {
  return typeof children === "string" || typeof children === "number" ? (
    <Text className="leading-snug">{children}</Text>
  ) : (
    children
  );
}

export function Card({ className, ...props }: ViewProps) {
  return <View {...props} className={cn("rounded-[32rpx] border border-border bg-card text-card-foreground shadow-[0_8rpx_24rpx_rgba(35,25,15,0.06)]", className)} />;
}

export function CardHeader({ className, ...props }: ViewProps) {
  return <View {...props} className={cn("flex items-start justify-between gap-3 p-4", className)} />;
}

export function CardTitle({ className, children, ...props }: ViewProps) {
  return (
    <View {...props} className={cn("text-[32rpx] font-semibold leading-snug text-card-foreground", className)}>
      {withText(children)}
    </View>
  );
}

export function CardDescription({ className, children, ...props }: ViewProps) {
  return (
    <View {...props} className={cn("text-[24rpx] leading-relaxed text-muted-foreground", className)}>
      {withText(children)}
    </View>
  );
}

export function CardAction({ className, ...props }: ViewProps) {
  return <View {...props} className={cn("shrink-0", className)} />;
}

export function CardContent({ className, ...props }: ViewProps) {
  return <View {...props} className={cn("px-4 pb-4", className)} />;
}

export function CardFooter({ className, ...props }: ViewProps) {
  return <View {...props} className={cn("flex items-center gap-2 px-4 pb-4", className)} />;
}
