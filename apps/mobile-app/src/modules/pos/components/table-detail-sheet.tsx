import { Alert, Modal, Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Armchair,
  Check,
  CheckCircle2,
  CircleAlert,
  ReceiptText,
  RefreshCw,
  UtensilsCrossed,
  X,
} from "lucide-react-native";
import { router } from "expo-router";
import type { Order, OrderItem, TableSession } from "@restaurant/shared";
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
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { requestOrderingForTable } from "@/src/modules/ordering/lib/table-intent";
import { posApi, posKeys } from "../api";
import { formatClock, formatDuration, readableError, shortOrderNo } from "../lib/format";
import {
  deriveTableDisplayState,
  TABLE_DISPLAY_STATE_LABELS,
  type TableDisplayState,
} from "../lib/table-serving";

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

/** 桌台状态 chip 配色：已开台/出餐中/已上齐/待清台 */
const STATE_CHIP: Record<TableDisplayState, string> = {
  IDLE: "bg-muted text-muted-foreground",
  OPENED: "bg-info/10 text-info",
  HELD: "bg-sky-500/10 text-sky-500",
  SERVING: "bg-primary/10 text-primary",
  SERVED: "bg-success/10 text-success",
  TO_CLEAR: "bg-warning/15 text-warning",
};

/** 单张订单卡片：展示行快照（规格/选项/备注/退菜划掉）与收款状态；可上菜时逐菜勾选 */
function OrderBlock({
  order,
  canServe,
  busy,
  onToggleItem,
}: {
  order: Order;
  canServe: boolean;
  busy: boolean;
  onToggleItem: (item: OrderItem) => void;
}) {
  const items = order.items ?? [];
  const tone = ORDER_STATUS_TONE[order.status] ?? "bg-muted text-muted-foreground";
  const showPaymentTrail =
    order.status === "PAID" || order.status === "PREPARING" || order.status === "COMPLETED";
  // 只在这张单仍有未上的有效等叫菜时展示「等叫」，全部上齐后不再误标
  const heldPending = Boolean(order.holdAt) && !order.calledAt && items.some(
    (item) =>
      Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 && !item.servedAt,
  );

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
            {heldPending ? (
              <Text className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-500">
                等叫
              </Text>
            ) : null}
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
        <View className="border-border/60 mt-2.5 gap-0.5 border-t pt-2">
          {items.map((item) => {
            const voidedQty = item.voidedQuantity ?? 0;
            const effQty = Math.max(0, item.quantity - voidedQty);
            const effAmount = Math.max(
              0,
              Math.round((item.lineAmount - (item.voidedAmount ?? 0)) * 100) / 100,
            );
            const voidedOut = effQty === 0;
            const served = Boolean(item.servedAt);
            const interactive = canServe && !voidedOut;
            const qtyText =
              item.weight === null || item.weight === undefined
                ? `×${effQty}`
                : `${item.weight}${item.unit}`;
            const modifiers = item.modifiersSnapshot ?? [];
            const row = (
              <>
                {voidedOut ? (
                  <View className="mt-0.5 h-5 w-5" />
                ) : (
                  <View
                    className={`mt-0.5 h-5 w-5 items-center justify-center rounded-full border ${
                      served
                        ? "bg-success border-success"
                        : interactive
                          ? "border-border bg-background"
                          : "border-border/60 bg-muted/40"
                    }`}
                  >
                    {served ? <Icon as={Check} size={13} className="text-white" /> : null}
                  </View>
                )}
                <View className="flex-1">
                  <Text
                    className={`text-[13px] ${
                      voidedOut
                        ? "text-muted-foreground line-through"
                        : served
                          ? "text-muted-foreground"
                          : "text-foreground"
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
                    voidedOut
                      ? "text-muted-foreground line-through"
                      : served
                        ? "text-muted-foreground"
                        : "text-foreground"
                  }`}
                >
                  {formatMoney(effAmount)}
                </Text>
              </>
            );
            return interactive ? (
              <Pressable
                key={item.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: served, disabled: busy }}
                accessibilityLabel={`${item.goodsName} ${served ? "已上，点按撤销" : "未上，点按标记已上"}`}
                disabled={busy}
                onPress={() => onToggleItem(item)}
                className={`flex-row items-start gap-2 rounded-lg py-1 active:bg-muted/50 ${
                  busy ? "opacity-60" : ""
                }`}
              >
                {row}
              </Pressable>
            ) : (
              <View key={item.id} className="flex-row items-start gap-2 py-1">
                {row}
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
 * 桌台详情浮层（门店 Tab）。
 *
 * 查看桌况 / 账单 / 已点菜单，并允许门店前厅员工（pos:floor:write）标记/撤销菜品已上：
 * - 逐道点菜行勾选；全部勾选到最后一道，或直接点「全部上齐」，都先弹确认；
 * - 桌台出餐状态由后端按订单行实时派生（下单即出餐中，全上齐即已上齐，加菜自动回出餐中）；
 * - 开台、收款、结账、清台、重新开台仍不在本页——开台点单走底部「点单」Tab，收银清台在桌面收银台。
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
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  /** 前厅权限：上菜与从空闲桌进入代客点单共用 */
  const canFloor = canUsePos(user, "floor");

  const detailQuery = useQuery({
    queryKey: posKeys.sessionDetail(sessionId ?? "none"),
    queryFn: () => posApi.sessionDetail(sessionId as string),
    enabled: visible && Boolean(sessionId),
    staleTime: 5_000,
    refetchInterval: visible && sessionId ? 15_000 : false,
    retry: false,
  });

  const detail: TableSession | null = sessionId ? (detailQuery.data ?? null) : null;

  /** 标记/撤销上菜：服务端返回最新桌台详情，直接回填并让门店列表重新取数 */
  const serveMutation = useMutation({
    mutationFn: (input: { itemIds: string[]; served: boolean }) => {
      if (!sessionId) throw new Error("桌台会话不存在");
      return posApi.setServedItems(sessionId, input);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(posKeys.sessionDetail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: posKeys.sessions(updated.storeId) });
    },
    onError: (err) => {
      Alert.alert("没有更新成功", readableError(err, "上菜状态保存失败，请重试"));
    },
  });

  /** 整桌等叫 / 叫起：员工最终决定，成功后回填会话并刷新桌卡 */
  const holdMutation = useMutation({
    mutationFn: (held: boolean) => {
      if (!sessionId) throw new Error("桌台会话不存在");
      return posApi.setKitchenHold(sessionId, { held });
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(posKeys.sessionDetail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: posKeys.sessions(updated.storeId) });
    },
    onError: (err) => {
      Alert.alert("没有更新成功", readableError(err, "等叫状态保存失败，请重试"));
    },
  });

  if (!table) {
    return (
      <Modal visible={false} transparent>
        <View />
      </Modal>
    );
  }

  /** 展示态：读取中先按「已开台」占位，避免短暂闪「空闲」 */
  const tableState: TableDisplayState = !sessionId
    ? "IDLE"
    : detail
      ? deriveTableDisplayState(detail)
      : "OPENED";
  const statusText = TABLE_DISPLAY_STATE_LABELS[tableState];
  const statusTone = STATE_CHIP[tableState];
  const serving = detail?.serving ?? { state: "NONE" as const, total: 0, served: 0, pending: 0 };
  const busy = serveMutation.isPending || holdMutation.isPending;
  const canWriteServing =
    canFloor && detail !== null && detail.status !== "CLOSED" && detail.status !== "ABANDONED";
  // 当前可上菜的有效行（未取消订单 + 未整行退掉 + 尚未上）：作为显式 itemIds 提交
  const pendingItems = (detail?.orders ?? []).flatMap((order) =>
    order.status === "CANCELLED"
      ? []
      : (order.items ?? []).filter(
          (item) =>
            Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 && !item.servedAt,
        ),
  );

  const runServe = (itemIds: string[], served: boolean) => {
    if (busy || itemIds.length === 0) return;
    serveMutation.mutate({ itemIds, served });
  };

  /** 全部上齐（直接点按钮，或逐道勾到最后一道）：必须确认，避免误清后厨大屏 */
  const confirmServeAll = (itemIds: string[], message: string) => {
    if (busy || itemIds.length === 0) return;
    Alert.alert("确认全部上齐", message, [
      { text: "取消", style: "cancel" },
      { text: "确认全部上齐", onPress: () => runServe(itemIds, true) },
    ]);
  };

  const handleServeAll = () => {
    if (!canWriteServing || busy || pendingItems.length === 0) return;
    confirmServeAll(
      pendingItems.map((item) => item.id),
      `还有 ${serving.pending} 道菜未标记已上。确认后本桌变为「已上齐」，后厨大屏会移除本桌。`,
    );
  };

  /** 本桌是否存在「仍有待上菜」的等叫单（全部上齐的等叫单不需要员工再叫起） */
  const hasHeldOrders = (detail?.orders ?? []).some((order) => {
    if (order.status === "CANCELLED" || !order.holdAt || order.calledAt) return false;
    return (order.items ?? []).some(
      (item) =>
        Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 && !item.servedAt,
    );
  });

  const handleToggleHold = () => {
    if (!canWriteServing || busy || detail?.status !== "OPEN" || serving.pending <= 0) return;
    const nextHeld = !hasHeldOrders;
    Alert.alert(
      nextHeld ? "确认整桌等叫" : "确认叫起整桌",
      nextHeld
        ? "后厨将暂不制作本桌待上菜品；等叫期间新加菜单会继续等叫。"
        : "叫起后后厨开始制作，KDS 会从叫起时刻重新计算等待时间。",
      [
        { text: "取消", style: "cancel" },
        {
          text: nextHeld ? "确认等叫" : "确认叫起",
          onPress: () => holdMutation.mutate(nextHeld),
        },
      ],
    );
  };

  const handleToggleItem = (item: OrderItem) => {
    if (!canWriteServing || busy) return;
    if (item.servedAt) {
      // 撤销已上：立即生效，后厨大屏重新显示这道菜
      runServe([item.id], false);
      return;
    }
    if (serving.pending <= 1) {
      // 勾选的是最后一道未上的菜：等同「全部上齐」，同样先确认
      confirmServeAll(
        [item.id],
        `「${item.goodsName}」是最后一道未上的菜。确认后本桌变为「已上齐」，后厨大屏会移除本桌。`,
      );
      return;
    }
    runServe([item.id], true);
  };

  /** 空闲桌「去点单」：写入一次性预选意图，关掉详情并打开点单选桌（点单页消费后立刻清空） */
  const handleGoOrder = () => {
    requestOrderingForTable(table.id);
    onClose();
    router.push("/ordering");
  };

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
            style={{ flexShrink: 1 }}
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

                    {/* 出餐进度：逐菜勾选与「全部上齐」并存；全部上齐需二次确认 */}
                    {serving.total > 0 ? (
                      <View className="border-border/70 bg-background mb-3 rounded-2xl border p-3.5">
                        <View className="flex-row items-center justify-between gap-2">
                          <View className="flex-1">
                            <View className="flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <Text className="text-foreground text-[13px] font-semibold">
                                出餐进度
                              </Text>
                              {hasHeldOrders ? (
                                <Text className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-500">
                                  {serving.state === "HELD" ? "等叫中" : "含等叫单"}
                                </Text>
                              ) : null}
                              <Text className="text-muted-foreground text-[12px]">
                                已上 {serving.served}/{serving.total} 道
                              </Text>
                            </View>
                          </View>
                          {serving.pending > 0 ? (
                            <View
                              className={`rounded-full px-2.5 py-1 ${
                                serving.state === "HELD" ? "bg-sky-500/10" : "bg-primary/10"
                              }`}
                            >
                              <Text
                                className={`text-[11px] font-semibold ${
                                  serving.state === "HELD" ? "text-sky-500" : "text-primary"
                                }`}
                              >
                                {serving.state === "HELD"
                                  ? `等叫 · 待上 ${serving.pending} 道`
                                  : `待上 ${serving.pending} 道`}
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
                            className={`h-full rounded-full ${
                              serving.state === "HELD" ? "bg-sky-500" : "bg-primary"
                            }`}
                            style={{
                              width: `${serving.total > 0 ? Math.round((serving.served / serving.total) * 100) : 0}%`,
                            }}
                          />
                        </View>
                        {canWriteServing && detail?.status === "OPEN" && serving.pending > 0 ? (
                          <View className="border-border/60 mt-3 flex-row items-center justify-between gap-2 border-t pt-2.5">
                            <Text className="text-muted-foreground flex-1 text-[12px]">
                              {hasHeldOrders
                                ? "含等叫单，后厨暂不制作等叫菜品"
                                : "默认立即出餐，可先等叫暂缓制作"}
                            </Text>
                            <Button
                              size="sm"
                              variant={hasHeldOrders ? "default" : "outline"}
                              disabled={busy}
                              onPress={handleToggleHold}
                              accessibilityLabel={hasHeldOrders ? "叫起整桌" : "整桌等叫"}
                            >
                              <Text>
                                {holdMutation.isPending
                                  ? "保存中…"
                                  : hasHeldOrders
                                    ? "叫起整桌"
                                    : "整桌等叫"}
                              </Text>
                            </Button>
                          </View>
                        ) : null}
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
                          <OrderBlock
                            key={order.id}
                            order={order}
                            canServe={canWriteServing && order.status !== "CANCELLED"}
                            busy={busy}
                            onToggleItem={handleToggleItem}
                          />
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
                {canFloor ? (
                  <Button size="lg" className="mt-2 w-full" onPress={handleGoOrder}>
                    <Icon as={UtensilsCrossed} size={17} className="text-primary-foreground" />
                    <Text>去点单</Text>
                  </Button>
                ) : (
                  <Text className="text-muted-foreground text-center text-[11px] leading-4">
                    本页仅查看桌况；如需开台点单，请前往底部「点单」→「堂食点单」。
                  </Text>
                )}
              </View>
            )}
          </ScrollView>

          {/* 固定在浮层底部的「全部上齐」：长菜单下逐道上菜时不用滚回顶部 */}
          {detail && canWriteServing && serving.pending > 0 ? (
            <View className="border-border/70 bg-card border-t px-5 pt-3">
              <Button
                size="lg"
                disabled={busy}
                onPress={handleServeAll}
                accessibilityLabel="全部上齐"
              >
                <Icon as={CheckCircle2} size={17} className="text-primary-foreground" />
                <Text>{busy ? "保存中…" : `全部上齐（待上 ${serving.pending} 道）`}</Text>
              </Button>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}