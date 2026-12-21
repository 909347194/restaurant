import type { ComponentPropsWithoutRef } from "react";

import { Input as TaroInput } from "@tarojs/components";

import { cn } from "../../lib/utils";

export interface InputProps extends ComponentPropsWithoutRef<typeof TaroInput> {}

export function Input({ className, ...props }: InputProps) {
  return (
    <TaroInput
      {...props}
      className={cn(
        "h-10 w-full rounded-xl border border-input bg-background px-3 text-[32rpx] text-foreground",
        className,
      )}
    />
  );
}
