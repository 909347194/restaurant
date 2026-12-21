import { Text, View } from "@tarojs/components";

import { cn } from "../../lib/utils";

export interface StepperProps {
  value: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  className?: string;
  onChange: (next: number) => void;
}

/** 数量步进器（点单页规格弹层、购物车共用）；也以 QuantityStepper 名称导出 */
export function Stepper({ value, min = 1, max = 99, disabled = false, className, onChange }: StepperProps) {
  const canDecrease = !disabled && value > min;
  const canIncrease = !disabled && value < max;

  return (
    <View className={cn("flex items-center gap-2", className)}>
      <View
        className={cn(
          "c-press c-hit flex h-9 w-9 items-center justify-center rounded-full",
          canDecrease ? "bg-secondary text-secondary-foreground" : "bg-secondary text-muted-foreground opacity-50",
        )}
        onClick={() => {
          if (canDecrease) onChange(value - 1);
        }}
      >
        <Text className="text-[32rpx] leading-none">−</Text>
      </View>
      <Text className="min-w-[48rpx] text-center text-[28rpx] font-semibold text-foreground">{value}</Text>
      <View
        className={cn(
          "c-press c-hit flex h-9 w-9 items-center justify-center rounded-full",
          canIncrease ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground opacity-50",
        )}
        onClick={() => {
          if (canIncrease) onChange(value + 1);
        }}
      >
        <Text className="text-[32rpx] leading-none">+</Text>
      </View>
    </View>
  );
}

export { Stepper as QuantityStepper };
