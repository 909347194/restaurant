import type { ComponentPropsWithoutRef } from "react";

import { Text, View } from "@tarojs/components";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

export const badgeVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[24rpx] font-medium leading-none",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        outline: "border border-border bg-card text-foreground",
        destructive: "bg-destructive text-destructive-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends ComponentPropsWithoutRef<typeof View>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, children, ...props }: BadgeProps) {
  return (
    <View {...props} className={cn(badgeVariants({ variant }), className)}>
      <Text className="leading-none">{children}</Text>
    </View>
  );
}
