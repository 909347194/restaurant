import { Text, View } from "@tarojs/components";

interface QuantityStepperProps {
  value: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}

export function QuantityStepper({
  value,
  min = 1,
  max = 99,
  disabled = false,
  onChange,
}: QuantityStepperProps) {
  const canDecrease = !disabled && value > min;
  const canIncrease = !disabled && value < max;

  return (
    <View className="flex items-center gap-2">
      <View
        className={`c-press flex h-7 w-7 items-center justify-center rounded-full ${
          canDecrease
            ? "bg-[var(--c-surface-2)] text-[var(--c-text)]"
            : "bg-[var(--c-surface-2)] text-[var(--c-muted)] opacity-50"
        }`}
        onClick={() => {
          if (canDecrease) onChange(value - 1);
        }}
      >
        <Text className="text-[16px] leading-none">−</Text>
      </View>
      <Text className="min-w-[24px] text-center text-[14px] font-semibold">{value}</Text>
      <View
        className={`c-press flex h-7 w-7 items-center justify-center rounded-full ${
          canIncrease
            ? "bg-[var(--c-primary)] text-[var(--c-on-primary)]"
            : "bg-[var(--c-surface-2)] text-[var(--c-muted)] opacity-50"
        }`}
        onClick={() => {
          if (canIncrease) onChange(value + 1);
        }}
      >
        <Text className="text-[16px] leading-none">+</Text>
      </View>
    </View>
  );
}