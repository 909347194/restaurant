/**
 * 称重菜待录入判断与金额录入浮层（桌台详情 / 外带详情共用）：
 * 口径与后端一致：WEIGHTED 行 weight 为空或有效金额（lineAmount - voidedAmount）<= 0 视为待称重；
 * 金额必填（>0），重量选填（>0，不填由服务端按 金额 ÷ 单价 折算）。
 */
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { X } from "lucide-react-native";
import type { Order, OrderItem } from "@restaurant/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import { formatMoney } from "@/src/shared/format/money";
import { posApi } from "../api";
import { readableError } from "../lib/format";

export function isPendingWeightItem(item: OrderItem): boolean {
  if (item.pricingType !== "WEIGHTED") return false;
  const effectiveAmount = Math.max(0, Number(item.lineAmount ?? 0) - Number(item.voidedAmount ?? 0));
  const hasWeight = item.weight !== null && item.weight !== undefined && Number(item.weight) > 0;
  return !hasWeight || effectiveAmount <= 0;
}

export function orderHasPendingWeight(order: Order): boolean {
  return (order.items ?? []).some(
    (item) => isPendingWeightItem(item) && item.quantity - (item.voidedQuantity ?? 0) > 0,
  );
}

export interface WeightEntrySheetProps {
  order: Order;
  item: OrderItem;
  onClose: () => void;
  onSaved: (updated: Order) => void;
}

export function WeightEntrySheet({ order, item, onClose, onSaved }: WeightEntrySheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const [amountText, setAmountText] = useState("");
  const [weightText, setWeightText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const unitPrice = Number(item.unitPrice ?? 0);
  const amount = useMemo(() => {
    const value = Number(amountText.trim());
    return Number.isFinite(value) && value > 0 ? Math.round((value + Number.EPSILON) * 100) / 100 : null;
  }, [amountText]);
  const weight = useMemo(() => {
    if (!weightText.trim()) return undefined;
    const value = Number(weightText.trim());
    return Number.isFinite(value) && value > 0 ? Math.round((value + Number.EPSILON) * 1000) / 1000 : null;
  }, [weightText]);
  const derivedWeight = useMemo(() => {
    if (amount === null) return null;
    if (weight !== undefined && weight !== null) return weight;
    if (unitPrice <= 0) return null;
    return Math.round((amount / unitPrice + Number.EPSILON) * 1000) / 1000;
  }, [amount, weight, unitPrice]);

  const mutation = useMutation({
    mutationFn: (payload: { amount: number; weight?: number }) =>
      posApi.updateOrderItemWeight(order.id, item.id, payload),
    onSuccess: (updated) => {
      setError(null);
      onSaved(updated);
    },
    onError: (err) => setError(readableError(err, "称重金额录入失败，请重试")),
  });

  const submit = () => {
    setError(null);
    if (amount === null) {
      setError("请输入大于 0 的称重金额");
      return;
    }
    if (weightText.trim() && (weight === null || weight === undefined)) {
      setError("重量需为大于 0 的数字，或留空由系统折算");
      return;
    }
    mutation.mutate({
      amount,
      ...(weight !== undefined && weight !== null ? { weight } : {}),
    });
  };

  return (
    <View className="absolute inset-0 z-30 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭称重金额录入"
        onPress={mutation.isPending ? undefined : onClose}
      />
      <View
        className="bg-card rounded-t-3xl px-5 pt-5"
        style={[
          { paddingBottom: Math.max(insets.bottom, 12) + 10 },
          sheetFrameStyle(isWide, insets.bottom),
        ]}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-1">
            <Text className="text-foreground text-[17px] font-bold">录入称重金额</Text>
            <Text className="text-muted-foreground mt-0.5 text-[12px]">
              {item.goodsName} · 单价 {formatMoney(unitPrice)}/{item.unit}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭称重金额录入"
            disabled={mutation.isPending}
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        <View className="mt-4">
          <Text className="text-foreground text-[13px] font-semibold">
            称重金额（元）<Text className="text-destructive"> *</Text>
          </Text>
          <Input
            className="mt-2"
            value={amountText}
            onChangeText={(text) => {
              setAmountText(text.replace(/[^\d.]/g, ""));
              setError(null);
            }}
            keyboardType="decimal-pad"
            inputMode="decimal"
            placeholder="如：58.00"
            accessibilityLabel="称重金额"
            editable={!mutation.isPending}
          />
        </View>

        <View className="mt-3">
          <Text className="text-foreground text-[13px] font-semibold">
            实际重量（{item.unit}，选填）
          </Text>
          <Input
            className="mt-2"
            value={weightText}
            onChangeText={(text) => {
              setWeightText(text.replace(/[^\d.]/g, ""));
              setError(null);
            }}
            keyboardType="decimal-pad"
            inputMode="decimal"
            placeholder="不填则按 金额 ÷ 单价 折算"
            accessibilityLabel="实际重量"
            editable={!mutation.isPending}
          />
        </View>

        {amount !== null ? (
          <View className="bg-muted mt-3 rounded-xl px-3 py-2">
            <Text className="text-muted-foreground text-[12px] leading-5">
              {derivedWeight !== null ? `折算重量约 ${derivedWeight} ${item.unit}，` : ""}
              录入后本单应收增加 <Text className="text-foreground font-semibold">{formatMoney(amount)}</Text>
            </Text>
          </View>
        ) : null}

        <InlineError message={error} />

        <Button
          size="lg"
          className="mt-4 self-stretch"
          accessibilityLabel="确认录入称重金额"
          disabled={mutation.isPending || amount === null}
          onPress={submit}
        >
          <Text>{mutation.isPending ? "保存中…" : "确认录入"}</Text>
        </Button>
      </View>
    </View>
  );
}
