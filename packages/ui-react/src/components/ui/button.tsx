import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { Text, View } from "@tarojs/components";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "c-press inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[24rpx] text-[28rpx] font-semibold leading-none transition-colors active:opacity-85",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        outline: "border border-border bg-card text-foreground",
        ghost: "bg-transparent text-foreground",
        destructive: "bg-destructive text-destructive-foreground",
        link: "bg-transparent text-primary underline underline-offset-4",
      },
      size: {
        sm: "h-8 px-3.5 text-[24rpx]",
        default: "h-10 px-5",
        lg: "h-11 px-6 text-[30rpx]",
        icon: "h-9 w-9 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ViewProps = ComponentPropsWithoutRef<typeof View>;

export interface ButtonProps
  extends Omit<ViewProps, "children">,
    VariantProps<typeof buttonVariants> {
  disabled?: boolean;
  loading?: boolean;
  children?: ReactNode;
}

export function Button({
  className,
  variant,
  size,
  disabled = false,
  loading = false,
  onClick,
  children,
  ...props
}: ButtonProps) {
  const inactive = disabled || loading;
  return (
    <View
      {...props}
      className={cn(buttonVariants({ variant, size }), size === "icon" && "c-hit", inactive && "pointer-events-none opacity-50", className)}
      onClick={(event) => {
        if (inactive) return;
        onClick?.(event);
      }}
    >
      {loading ? (
        <View className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
      ) : null}
      {typeof children === "string" || typeof children === "number" ? (
        <Text className="leading-none">{children}</Text>
      ) : (
        children
      )}
    </View>
  );
}
