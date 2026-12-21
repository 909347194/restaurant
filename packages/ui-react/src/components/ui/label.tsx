import type { ComponentPropsWithoutRef } from "react";

import { Text, View } from "@tarojs/components";

import { cn } from "../../lib/utils";

export interface LabelProps extends ComponentPropsWithoutRef<typeof View> {}

export function Label({ className, children, ...props }: LabelProps) {
  return (
    <View {...props} className={cn("inline-flex items-center text-[26rpx] font-medium text-foreground", className)}>
      <Text>{children}</Text>
    </View>
  );
}
