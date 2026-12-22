import type { ComponentPropsWithoutRef } from "react";

import { View } from "@tarojs/components";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

export const spinnerVariants = cva(
  "animate-spin rounded-full border-4 border-secondary border-t-primary",
  {
    variants: {
      size: {
        sm: "h-5 w-5 border-2",
        default: "h-10 w-10",
        lg: "h-12 w-12",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
);

export interface SpinnerProps
  extends ComponentPropsWithoutRef<typeof View>,
    VariantProps<typeof spinnerVariants> {}

export function Spinner({ className, size, ...props }: SpinnerProps) {
  return <View {...props} className={cn(spinnerVariants({ size }), className)} />;
}
