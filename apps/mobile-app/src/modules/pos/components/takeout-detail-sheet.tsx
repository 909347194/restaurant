import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  CircleAlert,
  ReceiptText,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react-native";
import type { Order, OrderItem, PageData } from "@restaurant/shared";
import { ORDER_STATUS_LABELS } from "@restaurant/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { formatMoney } from "@/src/shared/format/money";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { posApi, posKeys } from "../api";
import { formatClock, formatDuration, readableError, shortOrderNo } from "../lib/format";
import { serveMarkedTap, serveUndoTap } from "../lib/serve-feedback";
import { patchItemsServed, patchOrderInPage, singleOrderServing } from "../lib/table-serving";
import { PayOrderSheet } from "./pay-order-sheet";
import { ServingItemList } from "./serving-item-list";
import {
  isPendingWeightItem,
  orderHasPendingWeight,
  WeightEntrySheet,
} from "./weight-entry-sheet";

export interface TakeoutDetailSheetProps {
  visible: boolean;
  /** 外带订单 id；null 不请求 */
  orderId: string | null;
  now: number;
  onClose: () => void;
}

/**
 * 现场「外带」区的订单详情浮层：看菜品/单菜备注/整单备注，并逐道或一键标记已上。
 *
 * 与桌台详情同一套上菜交互（整行 56dp 点「上菜」、已上只能「撤销」、6 秒撤销条、全部上齐前确认），
 * 只是数据接口换成订单级 `PATCH /orders/:id/served-items`（外带不挂桌会话）。
 * 未收款且当前员工有收银权限时，可直接在这里收款（复用 PayOrderSheet）。
 */
export function TakeoutDetailSheet({
  visible,
  orderId,
  now,
  onClose,
}: TakeoutDetailSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const canFloor = canUsePos(user, "floor");
  const canPay = canUsePos(user, "cashier");

  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set());
  const savingRef = useRef<Set<string>>(new Set());
  const [undo, setUndo] = useState<{ itemIds: string[]; label: string } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [weightTarget, setWeightTarget] = useState<OrderItem | null>(null);

  const detailQuery = useQuery({
    queryKey: posKeys.orderDetail(orderId ?? "none"),
    queryFn: () => posApi.orderDetail(orderId as string),
    enabled: visible && Boolean(orderId),
    staleTime: 5_000,
    refetchInterval: visible && orderId ? 15_000 : false,
    retry: false,
  });

  const order: Order | null = orderId ? (detailQuery.data ?? null) : null;

  const markSaving = useCallback((ids: string[], on: boolean) => {
    for (const id of ids) {
      if (on) savingRef.current.add(id);
      else savingRef.current.delete(id);
    }
    setSavingIds(new Set(savingRef.current));
  }, []);

  const clearUndo = useCallback(() => {
    if (undoTimer.current) {
      clearTimeout(undoTimer.current);
      undoTimer.current = null;
    }
    setUndo(null);
  }, []);

  const showUndo = useCallback((action: { itemIds: string[]; label: string }) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(action);
    undoTimer.current = setTimeout(() => {
      undoTimer.current = null;
      setUndo(null);
    }, 6_000);
  }, []);

  useEffect(() => {
    savingRef.current.clear();
    setSavingIds(new Set());
    clearUndo();
    setPayOpen(false);
    setWeightTarget(null);
  }, [orderId, clearUndo]);

  useEffect(
    () => () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
    },
    [],
  );

  const serveMutation = useMutation({
    mutationFn: (input: { itemIds: string[]; served: boolean }) => {
      if (!orderId) throw new Error("外带单不存在");
      return posApi.setOrderItemsServed(orderId, input);
    },
    onMutate: (input) => {
      markSaving(input.itemIds, true);
      const key = posKeys.orderDetail(orderId ?? "none");
      const prev = queryClient.getQueryData<Order>(key);
      if (prev) {
        const items = patchItemsServed([prev], input.itemIds, input.served, user?.name ?? null)[0]
          ?.items;
        const next = { ...prev, items: items ?? prev.items };
        queryClient.setQueryData<Order>(key, next);
        // 外带列表缓存是分页结构 { list, total }，只替换这一单，保持返回现场时进度正确
        queryClient.setQueryData<PageData<Order>>(posKeys.takeoutOrders(prev.storeId), (page) =>
          patchOrderInPage(page, next),
        );
      }
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(posKeys.orderDetail(updated.id), updated);
      if (savingRef.current.size === 0) {
        void queryClient.invalidateQueries({ queryKey: posKeys.takeoutOrders(updated.storeId) });
      }
    },
    onError: (err) => {
      // 失败以服务端为准重取详情与本店外带列表，不保留乐观改动
      void queryClient.invalidateQueries({ queryKey: posKeys.orderDetail(orderId ?? "none") });
      const storeId = queryClient.getQueryData<Order>(posKeys.orderDetail(orderId ?? "none"))
        ?.storeId;
      if (storeId) {
        void queryClient.invalidateQueries({ queryKey: posKeys.takeoutOrders(storeId) });
      }
      Alert.alert("没有更新成功", readableError(err, "上菜状态保存失败，请重试"));
    },
    onSettled: (_updated, _error, input) => {
      markSaving(input.itemIds, false);
    },
  });

  if (!visible) return null;

  const serving = singleOrderServing(order);
  const canWriteServing =
    canFloor &&
    order !== null &&
    ["CREATED", "PAID", "PREPARING"].includes(order.status) &&
    order.dineType === "TAKEOUT";
  const pendingItems = (order?.items ?? []).filter(
    (item) =>
      Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 && !item.servedAt,
  );

  const runServe = (itemIds: string[], served: boolean, label?: string) => {
    if (!canWriteServing || itemIds.length === 0) return;
    if (served) {
      serveMarkedTap();
      serveMutation.mutate({ itemIds, served });
      if (label) showUndo({ itemIds, label });
    } else {
      serveUndoTap();
      clearUndo();
      serveMutation.mutate({ itemIds, served });
    }
  };

  const confirmServeAll = (itemIds: string[], message: string, label: string) => {
    if (!canWriteServing || itemIds.length === 0) return;
    Alert.alert("确认全部上齐", message, [
      { text: "取消", style: "cancel" },
      { text: "确认全部上齐", onPress: () => runServe(itemIds, true, label) },
    ]);
  };

  const handleServeAll = () => {
    if (!canWriteServing || pendingItems.length === 0) return;
    if (pendingItems.some(isPendingWeightItem)) {
      Alert.alert("请先录入称重金额", "有称重菜尚未录入称重金额，请先录入后再标记上菜。");
      return;
    }
    confirmServeAll(
      pendingItems.map((item) => item.id),
      `还有 ${serving.pending} 道菜未标记已上。确认后本单变为「已上齐」，后厨大屏会移除本单。`,
      `全部 ${pendingItems.length} 道菜`,
    );
  };

  const itemLabel = (item: OrderItem) => {
    const qty =
      item.pricingType === "WEIGHTED"
        ? isPendingWeightItem(item)
          ? "待称重"
          : `${item.weight}${item.unit}`
        : item.weight === null || item.weight === undefined
          ? `×${Math.max(0, item.quantity - (item.voidedQuantity ?? 0))}`
          : `${item.weight}${item.unit}`;
    return `${item.goodsName} ${qty}`;
  };

  const handleServeItem = (item: OrderItem) => {
    if (!canWriteServing || savingIds.has(item.id)) return;
    if (isPendingWeightItem(item)) {
      Alert.alert("请先录入称重金额", `「${item.goodsName}」是称重菜，请先录入称重金额后再上菜。`);
      return;
    }
    if (serving.pending <= 1) {
      confirmServeAll(
        [item.id],
        `「${item.goodsName}」是最后一道未上的菜。确认后本单变为「已上齐」，后厨大屏会移除本单。`,
        `${itemLabel(item)}（最后一道）`,
      );
      return;
    }
    runServe([item.id], true, itemLabel(item));
  };

  const handleUndoServeItem = (item: OrderItem) => {
    if (!canWriteServing || savingIds.has(item.id)) return;
    runServe([item.id], false);
  };

  const bottomPad = Math.max(insets.bottom, 12) + 10;
  const statusTone =
    order?.status === "CREATED"
      ? "bg-warning/10 text-warning"
      : order?.status === "PREPARING" || order?.status === "PAID"
        ? "bg-primary/10 text-primary"
        : "bg-muted text-muted-foreground";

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
          accessibilityLabel="关闭外带单详情"
          onPress={onClose}
        />

        <View
          className="bg-card max-h-[90%] rounded-t-3xl"
          style={[{ paddingBottom: bottomPad }, sheetFrameStyle(isWide, insets.bottom)]}
        >
          <View className="items-center pt-2.5">
            <View className="bg-border h-1 w-10 rounded-full" />
          </View>

          <View className="flex-row items-start justify-between px-5 pb-3 pt-3">
            <View className="flex-1 pr-3">
              <View className="flex-row items-center gap-2">
                <Text className="text-foreground text-[22px] font-bold tracking-tight">
                  外带 #{order ? shortOrderNo(order.orderNo) : "…"}
                </Text>
                {order ? (
                  <Text className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusTone}`}>
                    {ORDER_STATUS_LABELS[order.status] ?? order.status}
                  </Text>
                ) : null}
              </View>
              {order ? (
                <Text className="text-muted-foreground mt-1 text-[12px]">
                  {formatClock(order.createdAt)} 下单 · 已等 {formatDuration(order.createdAt, now)} ·{" "}
                  {order.status === "CREATED" ? "待收款" : "已收款"}
                </Text>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭外带单详情"
              onPress={onClose}
              className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
            >
              <Icon as={X} size={18} className="text-foreground" />
            </Pressable>
          </View>

          <ScrollView
            className="px-5"
            style={{ flexShrink: 1 }}
            contentContainerStyle={{ paddingBottom: 16 }}
            showsVerticalScrollIndicator={false}
          >
            {detailQuery.isLoading && !order ? (
              <LoadingState label="正在读取外带单…" className="py-8" />
            ) : null}

            {detailQuery.isError && !order ? (
              <View className="py-4">
                <InlineError
                  className="mt-0"
                  message={readableError(detailQuery.error, "外带单读取失败")}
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

            {order ? (
              <>
                {serving.total > 0 ? (
                  <View className="border-border/70 bg-background mb-3 rounded-2xl border p-3.5">
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="text-foreground text-[13px] font-semibold">出餐进度</Text>
                      {serving.pending > 0 ? (
                        <View className="bg-primary/10 rounded-full px-2.5 py-1">
                          <Text className="text-primary text-[11px] font-semibold">
                            待上 {serving.pending} 道 · 已上 {serving.served}/{serving.total}
                          </Text>
                        </View>
                      ) : (
                        <View className="flex-row items-center gap-1">
                          <Icon as={CheckCircle2} size={15} className="text-success" />
                          <Text className="text-success text-[12px] font-medium">
                            已全部上齐
                          </Text>
                        </View>
                      )}
                    </View>
                    <View className="bg-muted mt-2.5 h-1.5 overflow-hidden rounded-full">
                      <View
                        className="bg-primary h-full rounded-full"
                        style={{
                          width: `${serving.total > 0 ? Math.round((serving.served / serving.total) * 100) : 0}%`,
                        }}
                      />
                    </View>
                  </View>
                ) : null}

                {order.remark ? (
                  <View className="border-warning/25 bg-warning/10 mb-3 flex-row gap-2 rounded-2xl border p-3">
                    <Icon as={CircleAlert} size={15} className="text-warning mt-0.5" />
                    <Text className="text-foreground flex-1 text-[12px] leading-5">
                      整单备注：{order.remark}
                    </Text>
                  </View>
                ) : null}

                <View className="border-border/70 bg-background flex-row rounded-2xl border px-4 py-3">
                  <View className="flex-1">
                    <Text className="text-muted-foreground text-[11px]">应收</Text>
                    <Text className="text-foreground mt-0.5 text-[16px] font-bold">
                      {formatMoney(order.totalAmount)}
                    </Text>
                  </View>
                  <View className="flex-1">
                    <Text className="text-muted-foreground text-[11px]">状态</Text>
                    <Text
                      className={`mt-0.5 text-[14px] font-bold ${
                        order.status === "CREATED" ? "text-warning" : "text-primary"
                      }`}
                    >
                      {order.status === "CREATED" ? "待收款" : "已收款"}
                    </Text>
                  </View>
                </View>

                <View className="mb-2 mt-4 flex-row items-center justify-between px-1">
                  <Text className="text-foreground text-[13px] font-semibold">菜品明细</Text>
                  <Text className="text-muted-foreground text-[11px]">
                    共 {(order.items ?? []).length} 行
                  </Text>
                </View>

                {order.status === "CREATED" &&
                (order.items ?? []).some(
                  (item) =>
                    isPendingWeightItem(item) &&
                    Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 &&
                    !item.servedAt,
                ) ? (
                  <View className="border-warning/30 bg-warning/10 mb-2.5 gap-1.5 rounded-xl border px-3 py-2.5">
                    <Text className="text-warning text-[12px] font-semibold">称重菜待录入金额</Text>
                    {(order.items ?? [])
                      .filter(
                        (item) =>
                          isPendingWeightItem(item) &&
                          Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 &&
                          !item.servedAt,
                      )
                      .map((item) => (
                        <View key={item.id} className="flex-row items-center justify-between gap-2">
                          <View className="min-w-0 flex-1">
                            <Text className="text-foreground text-[13px] font-medium" numberOfLines={1}>
                              {item.goodsName}
                            </Text>
                            <Text className="text-muted-foreground text-[11px]">
                              单价 {formatMoney(item.unitPrice)}/{item.unit} · 待称重
                            </Text>
                          </View>
                          {canWriteServing ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`录入${item.goodsName}称重金额`}
                              onPress={() => setWeightTarget(item)}
                              className="border-warning/50 bg-card h-9 shrink-0 items-center justify-center rounded-lg border px-3 active:opacity-80"
                            >
                              <Text className="text-foreground text-[12px] font-semibold">录入金额</Text>
                            </Pressable>
                          ) : null}
                        </View>
                      ))}
                  </View>
                ) : null}

                {(order.items ?? []).length === 0 ? (
                  <View className="border-border items-center gap-1.5 rounded-2xl border border-dashed px-4 py-7">
                    <Icon as={ReceiptText} size={22} className="text-muted-foreground" />
                    <Text variant="muted" className="text-[12px]">
                      这张外带单没有菜品行
                    </Text>
                  </View>
                ) : (
                  <View className="border-border/70 bg-card rounded-2xl border px-3.5 py-1">
                    <ServingItemList
                      items={order.items ?? []}
                      canServe={canWriteServing}
                      cancelled={order.status === "CANCELLED"}
                      savingIds={savingIds}
                      onServe={handleServeItem}
                      onUndoServe={handleUndoServeItem}
                    />
                  </View>
                )}

                {order.status === "CANCELLED" ? (
                  <Text className="text-muted-foreground mt-3 text-[12px]">
                    本单已取消{order.cancelReason ? `：${order.cancelReason}` : ""}
                  </Text>
                ) : null}
              </>
            ) : null}
          </ScrollView>

          {order && (undo || (canWriteServing && serving.pending > 0) || (order.status === "CREATED" && canPay)) ? (
            <View className="border-border/70 bg-card gap-2 border-t px-5 pt-3">
              {undo ? (
                <View className="border-success/25 bg-success/10 flex-row items-center gap-2 rounded-2xl border px-3 py-1.5">
                  <Icon as={CheckCircle2} size={15} className="text-success" />
                  <Text numberOfLines={1} className="text-foreground flex-1 text-[12px]">
                    已上 {undo.label}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`撤销上菜：${undo.label}`}
                    onPress={() => {
                      if (!undo) return;
                      runServe(undo.itemIds, false);
                    }}
                    className="border-border bg-card h-9 min-w-[56px] flex-row items-center justify-center gap-1 rounded-lg border px-2.5 active:opacity-80"
                  >
                    <Icon as={Undo2} size={13} className="text-foreground" />
                    <Text className="text-foreground text-[12px] font-semibold">撤销</Text>
                  </Pressable>
                </View>
              ) : null}

              {order.status === "CREATED" && canPay ? (
                <Button
                  size="lg"
                  disabled={orderHasPendingWeight(order)}
                  onPress={() => {
                    if (orderHasPendingWeight(order)) {
                      Alert.alert("请先录入称重金额", "本单含待录入金额的称重菜，请先录入后再收款。");
                      return;
                    }
                    setPayOpen(true);
                  }}
                  accessibilityLabel="收款"
                >
                  <Text>
                    {orderHasPendingWeight(order)
                      ? "待录入称重金额"
                      : `收款 ${formatMoney(order.totalAmount)}`}
                  </Text>
                </Button>
              ) : null}
              {canWriteServing && serving.pending > 0 ? (
                <Button
                  size="lg"
                  variant={order.status === "CREATED" && canPay ? "outline" : "default"}
                  disabled={savingIds.size > 0}
                  onPress={handleServeAll}
                  accessibilityLabel="全部上齐"
                >
                  <Icon
                    as={CheckCircle2}
                    size={17}
                    className={
                      order.status === "CREATED" && canPay ? "text-foreground" : "text-primary-foreground"
                    }
                  />
                  <Text>
                    {savingIds.size > 0 ? "保存中…" : `全部上齐（待上 ${serving.pending} 道）`}
                  </Text>
                </Button>
              ) : null}
            </View>
          ) : null}
        </View>

        {payOpen && order ? (
          <PayOrderSheet
            order={order}
            onClose={() => setPayOpen(false)}
            onPaid={(paid) => {
              setPayOpen(false);
              queryClient.setQueryData(posKeys.orderDetail(paid.id), paid);
              void queryClient.invalidateQueries({ queryKey: posKeys.takeoutOrders(order.storeId) });
            }}
          />
        ) : null}

        {weightTarget && order ? (
          <WeightEntrySheet
            order={order}
            item={weightTarget}
            onClose={() => setWeightTarget(null)}
            onSaved={(updatedOrder) => {
              setWeightTarget(null);
              Alert.alert(
                "已录入称重金额",
                `「${weightTarget.goodsName}」订单应收已更新为 ${formatMoney(updatedOrder.totalAmount)}`,
              );
              queryClient.setQueryData(posKeys.orderDetail(updatedOrder.id), updatedOrder);
              void queryClient.invalidateQueries({
                queryKey: posKeys.takeoutOrders(updatedOrder.storeId),
              });
            }}
          />
        ) : null}
      </View>
    </Modal>
  );
}

