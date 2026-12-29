import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { X } from "lucide-react-native";
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type Order,
  type PaymentMethod,
} from "@restaurant/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { formatMoney } from "@/src/shared/format/money";
import { posApi } from "../api";
import { readableError, shortOrderNo } from "../lib/format";

export interface PayOrderSheetProps {
  /** 待收款订单；null 时不渲染 */
  order: Order | null;
  onClose: () => void;
  /** 收款成功：父级负责刷新桌态/会话详情，并自行决定提示文案 */
  onPaid: (paid: Order) => void;
}

/** 现金外默认按订单金额全额收款（实收 = 应收，无找零），避免手输错金额 */
function parseAmount(raw: string): number | null {
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * 收款浮层（叠在桌台详情之上，不用嵌套 Modal——iOS 上同时呈现两个 Modal 会互相抢占动画）。
 *
 * 口径与后端 payOrderSchema 一致：一单一次全额收款；实收不得低于订单金额；找零由服务端算，
 * 这里只做「找零/$ 还差多少」的即时预览，不信任前端传金额的校验在后端另有一份。
 */
export function PayOrderSheet({ order, onClose, onPaid }: PayOrderSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const [method, setMethod] = useState<PaymentMethod>("WECHAT");
  const [receivedText, setReceivedText] = useState("");
  /** 渠道流水号（选填，非现金时填写；用于日结对账清单与渠道账单逐笔核对） */
  const [channelTxnNo, setChannelTxnNo] = useState("");
  const [error, setError] = useState<string | null>(null);

  const orderId = order?.id ?? null;
  const total = order?.totalAmount ?? 0;

  useEffect(() => {
    if (!orderId) return;
    setMethod("WECHAT");
    setReceivedText(total.toFixed(2));
    setChannelTxnNo("");
    setError(null);
    // 只在切换到另一张订单时重置表单，不随 total 抖动
  }, [orderId]);

  const received = useMemo(() => {
    if (!orderId) return null;
    return method === "CASH" ? parseAmount(receivedText) : Math.round(total * 100) / 100;
  }, [method, receivedText, total, orderId]);

  const diff = received === null ? null : Math.round((received - total) * 100) / 100;

  const mutation = useMutation({
    mutationFn: () => {
      if (!orderId) throw new Error("没有待收款的订单");
      const txn = channelTxnNo.trim();
      return posApi.payOrder(orderId, {
        paymentMethod: method,
        receivedAmount: received ?? 0,
        ...(method !== "CASH" && txn ? { channelTxnNo: txn } : {}),
      });
    },
    onSuccess: (paid) => {
      setError(null);
      onPaid(paid);
    },
    onError: (err) => setError(readableError(err, "收款失败，请稍后重试")),
  });

  if (!order) return null;

  const insufficient = diff !== null && diff < 0;
  const disabled = mutation.isPending || received === null || insufficient;

  return (
    <View className="absolute inset-0 z-20 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭收款"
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
            <Text className="text-foreground text-[17px] font-bold">收款</Text>
            <Text className="text-muted-foreground mt-0.5 text-[12px]">
              订单尾号 {shortOrderNo(order.orderNo)} · 完整号 {order.orderNo}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭收款"
            disabled={mutation.isPending}
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        <View className="border-border/70 bg-background mt-4 rounded-2xl border px-4 py-3.5">
          <Text className="text-muted-foreground text-[11px]">应收</Text>
          <Text className="text-foreground mt-0.5 text-[28px] font-bold leading-8">
            {formatMoney(total)}
          </Text>
        </View>

        <Text className="text-foreground mt-4 text-[13px] font-semibold">支付方式</Text>
        <View className="mt-2 flex-row flex-wrap gap-2">
          {PAYMENT_METHODS.map((item) => {
            const selected = item === method;
            return (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityLabel={PAYMENT_METHOD_LABELS[item]}
                accessibilityState={{ selected }}
                disabled={mutation.isPending}
                onPress={() => {
                  setMethod(item);
                  if (item === "CASH") setChannelTxnNo("");
                  setError(null);
                }}
                className={`h-10 items-center justify-center rounded-xl border px-4 active:opacity-80 ${
                  selected ? "border-primary bg-primary/10" : "border-border bg-card"
                }`}
              >
                <Text
                  className={`text-[14px] ${
                    selected ? "text-primary font-semibold" : "text-foreground"
                  }`}
                >
                  {PAYMENT_METHOD_LABELS[item]}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {method === "CASH" ? (
          <View className="mt-4">
            <Text className="text-foreground text-[13px] font-semibold">实收金额（元）</Text>
            <Input
              className="mt-2"
              value={receivedText}
              onChangeText={(text) => {
                setReceivedText(text.replace(/[^\d.]/g, ""));
                setError(null);
              }}
              keyboardType="decimal-pad"
              inputMode="decimal"
              placeholder={total.toFixed(2)}
              accessibilityLabel="实收金额"
              editable={!mutation.isPending}
            />
            <View className="mt-2 flex-row items-center justify-between">
              {received === null ? (
                <Text className="text-muted-foreground text-[12px]">请输入实收金额</Text>
              ) : insufficient ? (
                <Text className="text-destructive text-[12px] font-medium">
                  实收不足，还差 {formatMoney(Math.abs(diff ?? 0))}
                </Text>
              ) : (
                <Text className="text-primary text-[12px] font-semibold">
                  找零 {formatMoney(diff ?? 0)}
                </Text>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="实收按刚好金额填入"
                disabled={mutation.isPending}
                onPress={() => {
                  setReceivedText(total.toFixed(2));
                  setError(null);
                }}
                className="bg-muted rounded-lg px-2.5 py-1.5 active:opacity-80"
              >
                <Text className="text-foreground text-[12px] font-medium">
                  刚好 {formatMoney(total)}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View className="mt-4">
            <Text className="text-foreground text-[13px] font-semibold">渠道流水号（选填）</Text>
            <Input
              className="mt-2"
              value={channelTxnNo}
              onChangeText={(text) => {
                setChannelTxnNo(text.slice(0, 64));
                setError(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="粘贴/扫描渠道交易流水号，用于日结对账"
              accessibilityLabel="渠道流水号"
              editable={!mutation.isPending}
            />
            <Text className="text-muted-foreground mt-2 text-[12px] leading-5">
              {PAYMENT_METHOD_LABELS[method]}按订单金额全额收款，无需找零；登记流水号后可在日结对账清单中与渠道账单核对。
            </Text>
          </View>
        )}

        <InlineError message={error} />

        <Button
          size="lg"
          className="mt-4 self-stretch"
          accessibilityLabel="确认收款"
          disabled={disabled}
          onPress={() => {
            setError(null);
            mutation.mutate();
          }}
        >
          <Text>
            {mutation.isPending ? "收款中…" : `确认收款 · ${PAYMENT_METHOD_LABELS[method]}`}
          </Text>
        </Button>
      </View>
    </View>
  );
}
