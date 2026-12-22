import { Modal, Pressable, ScrollView, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Armchair, CircleAlert, ReceiptText, RefreshCw, X } from "lucide-react-native";
import type { Order, TableSession } from "@restaurant/shared";
import {
  ORDER_DINE_TYPE_LABELS,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from "@restaurant/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { formatMoney } from "@/src/shared/format/money";
import { posApi, posKeys } from "../api";
import { formatClock, formatDuration, readableError, shortOrderNo } from "../lib/format";

export interface SelectedTable {
  id: string;
  name: string;
  zone: string | null;
  capacity: number;
}

export interface TableDetailSheetProps {
  visible: boolean;
  table: SelectedTable | null;
  /** 该桌当前占用会话（OPEN=用餐中 / SETTLED=待清台）；空闲为 null */
  sessionId: string | null;
  /** 父级时钟（30s 一跳），用于"坐了多久" */
  now: number;
  onClose: () => void;
}

const ORDER_STATUS_TONE: Record<string, string> = {
  CREATED: "bg-warning/10 text-warning",
  PAID: "bg-primary/10 text-primary",
  PREPARING: "bg-primary/10 text-primary",
  COMPLETED: "bg-muted text-muted-foreground",
  CANCELLED: "bg-muted text-muted-foreground",
};

/** 单张订单卡片：只读展示行快照（规格/选项/备注/退菜划掉）与收款状态 */
function OrderBlock({ order }: { order: Order }) {
  const items = order.items ?? [];
  const tone = ORDER_STATUS_TONE[order.status] ?? "bg-muted text-muted-foreground";
  const showPaymentTrail =
    order.status === "PAID" || order.status === "PREPARING" || order.status === "COMPLETED";

  return (
    <View className="border-border/70 bg-card rounded-2xl border p-3.5">
      <View className="flex-row items-start justify-between gap-2">
        <View className="flex-1">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-foreground text-[13px] font-semibold">
              尾号 {shortOrderNo(order.orderNo)}
            </Text>
            <Text className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${tone}`}>
              {ORDER_STATUS_LABELS[order.status] ?? order.status}
            </Text>
            {order.dineType === "TAKEOUT" ? (
              <Text className="text-muted-foreground text-[10px]">
                {ORDER_DINE_TYPE_LABELS.TAKEOUT}
              </Text>
            ) : null}
          </View>
          <Text className="text-muted-foreground mt-1 text-[11px]">
            {formatClock(order.createdAt)} 下单 ·{" "}
            {ORDER_SOURCE_LABELS[order.source] ?? order.source}
          </Text>
        </View>
        <Text className="text-foreground text-[15px] font-bold">
          {formatMoney(order.totalAmount)}
        </Text>
      </View>

      {items.length > 0 ? (
        <View className="border-border/60 mt-2.5 gap-1.5 border-t pt-2.5">
          {items.map((item) => {
            const voidedQty = item.voidedQuantity ?? 0;
            const effQty = Math.max(0, item.quantity - voidedQty);
            const effAmount = Math.max(
              0,
              Math.round((item.lineAmount - (item.voidedAmount ?? 0)) * 100) / 100,
            );
            const voidedOut = effQty === 0;
            const qtyText =
              item.weight === null || item.weight === undefined
                ? `×${effQty}`
                : `${item.weight}${item.unit}`;
            const modifiers = item.modifiersSnapshot ?? [];
            return (
              <View key={item.id} className="flex-row items-start justify-between gap-2">
                <View className="flex-1">
                  <Text
                    className={`text-[13px] ${
                      voidedOut ? "text-muted-foreground line-through" : "text-foreground"
                    }`}
                  >
                    {item.goodsName}
                    {item.skuName ? ` · ${item.skuName}` : ""}
                  </Text>
                  {modifiers.length > 0 ? (
                    <Text className="text-muted-foreground text-[11px]">
                      {modifiers.map((m) => m.optionName).join("、")}
                    </Text>
                  ) : null}
                  {item.remark ? (
                    <Text className="text-muted-foreground text-[11px]">备注：{item.remark}</Text>
                  ) : null}
                </View>
                <Text className="text-muted-foreground text-[12px]">{qtyText}</Text>
                <Text
                  className={`w-16 text-right text-[12px] ${
                    voidedOut ? "text-muted-foreground line-through" : "text-foreground"
                  }`}
                >
                  {formatMoney(effAmount)}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}

      {order.remark ? (
        <Text className="text-muted-foreground mt-2 text-[11px]">整单备注：{order.remark}</Text>
      ) : null}

      {order.status === "CREATED" ? (
        <View className="border-border/60 mt-2.5 flex-row items-center justify-between gap-2 border-t pt-2.5">
          <Text className="text-warning text-[11px] font-medium">待收款</Text>
          <Text className="text-muted-foreground text-[11px]">
            {formatMoney(order.totalAmount)} 未收
          </Text>
        </View>
      ) : showPaymentTrail ? (
        <View className="border-border/60 mt-2.5 border-t pt-2.5">
          <Text className="text-muted-foreground text-[11px]">
            {order.paidAt ? `${formatClock(order.paidAt)} 收款` : "已收款"}
            {order.paymentMethod ? ` · ${PAYMENT_METHOD_LABELS[order.paymentMethod]}` : ""}
            {order.paidByName ? ` · ${order.paidByName}` : ""}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * 桌台详情浮层（门店 Tab 的只读查看页）。
 *
 * 只做两件事：看该桌桌况与经营信息、看当前已下单的菜单与账单汇总。
 * 不提供开台、收款、结账、清台、重新开台等现场写操作——开台/代客点单走底部「点单」Tab，
 * 收银、清台等作业在门店桌面收银台完成。
 */
export function TableDetailSheet({
  visible,
  table,
  sessionId,
  now,
  onClose,
}: TableDetailSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();

  const detailQuery = useQuery({
    queryKey: posKeys.sessionDetail(sessionId ?? "none"),
    queryFn: () => posApi.sessionDetail(sessionId as string),
    enabled: visible && Boolean(sessionId),
    staleTime: 5_000,
    refetchInterval: visible && sessionId ? 15_000 : false,
    retry: false,
  });

  const detail: TableSession | null = sessionId ? (detailQuery.data ?? null) : null;

  if (!table) {
    return (
      <Modal visible={false} transparent>
        <View />
      </Modal>
    );
  }

  const sessionStatus = detail?.status ?? null;
  const statusText = sessionId ? (sessionStatus === "SETTLED" ? "待清台" : "用餐中") : "空闲";
  const statusTone = !sessionId
    ? "bg-muted text-muted-foreground"
    : sessionStatus === "SETTLED"
      ? "bg-warning/15 text-warning"
      : "bg-info/10 text-info";

  const zonePrefix = table.zone ? `${table.zone} · ` : "";
  const subtitle = sessionId
    ? detail
      ? `${zonePrefix}${detail.partySize} 人 · ${formatClock(detail.openedAt)} 开台（${formatDuration(detail.openedAt, now)}）· ${detail.openedByName}`
      : `${zonePrefix}正在读取桌台会话…`
    : `${zonePrefix}${table.capacity} 座 · 空闲`;

  const orders = detail ? [...(detail.orders ?? [])].reverse() : [];
  const orderCount = detail?.orderCount ?? 0;

  const bottomPad = Math.max(insets.bottom, 12) + 10;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-end">
        <Pressable
          className="absolute inset-0 bg-black/40"
          accessibilityLabel="关闭桌台详情"
          onPress={onClose}
        />

        <View
          className="bg-card max-h-[90%] rounded-t-3xl"
          style={[{ paddingBottom: bottomPad }, sheetFrameStyle(isWide, insets.bottom)]}
        >
          <View className="items-center pt-2.5">
            <View className="bg-border h-1 w-10 rounded-full" />
          </View>

          {/* 头部：桌名 + 占用态 + 副标题 */}
          <View className="flex-row items-start justify-between px-5 pb-3 pt-3">
            <View className="flex-1 pr-3">
              <View className="flex-row items-center gap-2">
                <Text
                  className="text-foreground text-[22px] font-bold tracking-tight"
                  accessibilityRole="header"
                >
                  {table.name}
                </Text>
                <Text
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusTone}`}
                >
                  {statusText}
                </Text>
              </View>
              <Text className="text-muted-foreground mt-1 text-[12px]">{subtitle}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭桌台详情"
              onPress={onClose}
              className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
            >
              <Icon as={X} size={18} className="text-foreground" />
            </Pressable>
          </View>

          <ScrollView
            className="px-5"
            contentContainerStyle={{ paddingBottom: 16 }}
            showsVerticalScrollIndicator={false}
          >
            {sessionId ? (
              <>
                {detailQuery.isLoading && !detail ? (
                  <LoadingState label="正在读取桌台账单…" className="py-8" />
                ) : null}

                {detailQuery.isError && !detail ? (
                  <View className="py-4">
                    <InlineError
                      className="mt-0"
                      message={readableError(detailQuery.error, "账单读取失败")}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3 self-center"
                      onPress={() => void detailQuery.refetch()}
                    >
                      <Icon as={RefreshCw} size={14} className="text-foreground" />
                      <Text>重试</Text>
                    </Button>
                  </View>
                ) : null}

                {detail ? (
                  <>
                    {detail.status === "SETTLED" ? (
                      <View className="border-warning/30 bg-warning/10 mb-3 flex-row gap-2 rounded-2xl border p-3">
                        <Icon as={CircleAlert} size={16} className="text-warning mt-0.5" />
                        <Text className="text-foreground flex-1 text-[12px] leading-5">
                          本桌已结账待清台
                          {detail.settledAt ? `（${formatClock(detail.settledAt)}）` : ""}
                          。以下为该桌已点菜单与账单明细。
                        </Text>
                      </View>
                    ) : null}

                    {/* 账单汇总：累计 / 已收 / 未收 */}
                    <View className="border-border/70 bg-background flex-row rounded-2xl border px-4 py-3">
                      {[
                        {
                          label: "累计消费",
                          value: formatMoney(detail.totalAmount),
                          cls: "text-foreground",
                        },
                        {
                          label: "已收",
                          value: formatMoney(detail.paidAmount),
                          cls: "text-primary",
                        },
                        {
                          label: "未收",
                          value: formatMoney(detail.unpaidAmount),
                          cls: detail.unpaidAmount > 0 ? "text-destructive" : "text-foreground",
                        },
                      ].map((cell) => (
                        <View key={cell.label} className="flex-1">
                          <Text className="text-muted-foreground text-[11px]">{cell.label}</Text>
                          <Text className={`mt-0.5 text-[16px] font-bold ${cell.cls}`}>
                            {cell.value}
                          </Text>
                        </View>
                      ))}
                    </View>

                    <View className="mb-2 mt-4 flex-row items-center justify-between px-1">
                      <Text className="text-foreground text-[13px] font-semibold">已点菜单</Text>
                      <Text className="text-muted-foreground text-[11px]">共 {orderCount} 单</Text>
                    </View>

                    {orders.length === 0 ? (
                      <View className="border-border items-center gap-1.5 rounded-2xl border border-dashed px-4 py-7">
                        <Icon as={ReceiptText} size={22} className="text-muted-foreground" />
                        <Text variant="muted" className="text-[12px]">
                          这桌还没有订单
                        </Text>
                      </View>
                    ) : (
                      <View className="gap-2.5">
                        {orders.map((order) => (
                          <OrderBlock key={order.id} order={order} />
                        ))}
                      </View>
                    )}
                  </>
                ) : null}
              </>
            ) : (
              <View className="border-border items-center gap-2 rounded-2xl border border-dashed px-4 py-7">
                <View className="bg-muted h-11 w-11 items-center justify-center rounded-2xl">
                  <Icon as={Armchair} size={20} className="text-muted-foreground" />
                </View>
                <Text className="text-foreground text-[14px] font-semibold">本桌暂未开台</Text>
                <Text className="text-muted-foreground text-center text-[12px] leading-5">
                  {zonePrefix}
                  {table.capacity} 座空闲中，暂无已点菜单。
                </Text>
                <Text className="text-muted-foreground text-center text-[11px] leading-4">
                  本页仅查看桌况；如需开台点单，请前往底部「点单」→「堂食点单」。
                </Text>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}