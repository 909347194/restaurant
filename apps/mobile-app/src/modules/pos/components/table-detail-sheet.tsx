import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Armchair,
  CheckCircle2,
  CircleAlert,
  ReceiptText,
  RefreshCw,
  Undo2,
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
  isOrderOnKitchenHold,
  mergeServing,
  patchItemsServed,
  splitPendingServingItems,
  TABLE_DISPLAY_STATE_LABELS,
  type TableDisplayState,
} from "../lib/table-serving";
import { serveMarkedTap, serveUndoTap } from "../lib/serve-feedback";
import { ServingItemList } from "./serving-item-list";
import {
  isPendingWeightItem,
  WeightEntrySheet,
} from "./weight-entry-sheet";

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

/** 单张订单卡片：单头（尾号/状态/金额/收款）+ 菜品行（上菜交互在 ServingItemList 里） */
function OrderBlock({
  order,
  canServe,
  canWeigh,
  savingIds,
  onServe,
  onUndoServe,
  onWeigh,
}: {
  order: Order;
  canServe: boolean;
  canWeigh: boolean;
  savingIds: ReadonlySet<string>;
  onServe: (item: OrderItem) => void;
  onUndoServe: (item: OrderItem) => void;
  onWeigh: (order: Order, item: OrderItem) => void;
}) {
  const items = order.items ?? [];
  const pendingWeighed =
    order.status === "CREATED"
      ? items.filter(
          (item) =>
            isPendingWeightItem(item) &&
            Math.max(0, item.quantity - (item.voidedQuantity ?? 0)) > 0 &&
            !item.servedAt,
        )
      : [];
  const tone = ORDER_STATUS_TONE[order.status] ?? "bg-muted text-muted-foreground";
  const showPaymentTrail =
    order.status === "PAID" || order.status === "PREPARING" || order.status === "COMPLETED";
  // 只在这张单仍有未上的有效等叫菜时展示「等叫」，全部上齐后不再误标
  const heldPending =
    isOrderOnKitchenHold(order) &&
    items.some(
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

      {pendingWeighed.length > 0 ? (
        <View className="border-warning/30 bg-warning/10 mt-2.5 gap-1.5 rounded-xl border px-3 py-2.5">
          <Text className="text-warning text-[12px] font-semibold">称重菜待录入金额</Text>
          {pendingWeighed.map((item) => (
            <View key={item.id} className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1">
                <Text className="text-foreground text-[13px] font-medium" numberOfLines={1}>
                  {item.goodsName}
                </Text>
                <Text className="text-muted-foreground text-[11px]">
                  单价 {formatMoney(item.unitPrice)}/{item.unit} · 待称重
                </Text>
              </View>
              {canWeigh ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`录入${item.goodsName}称重金额`}
                  onPress={() => onWeigh(order, item)}
                  className="border-warning/50 bg-card h-9 shrink-0 items-center justify-center rounded-lg border px-3 active:opacity-80"
                >
                  <Text className="text-foreground text-[12px] font-semibold">录入金额</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {items.length > 0 ? (
        <View className="border-border/60 mt-2.5 border-t pt-1">
          <ServingItemList
            items={items}
            canServe={canServe}
            held={heldPending}
            cancelled={order.status === "CANCELLED"}
            savingIds={savingIds}
            onServe={onServe}
            onUndoServe={onUndoServe}
          />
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
 * - 未上的菜行整行可点（56dp 高，右侧另有「上菜」块），点完立即乐观生效 + 触感 + 6 秒撤销条；
 * - 已上的菜行不可点，只有右侧「撤销」小按钮能改，避免手滑把上过的菜点回未上；
 * - 点到最后一道未上的菜，或直接点「全部上齐」，都先弹确认（后厨大屏会移除本桌）；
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

  /** 正在保存的行：只禁用被点的那一行，连续上多道菜不会被整表卡住 */
  const savingRef = useRef<Set<string>>(new Set());
  const lastDetailRef = useRef<TableSession | null>(null);
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set());
  /** 上菜后 6 秒内可一键撤销（误触的主要兜底，比让员工在长菜单里找回那一行靠谱） */
  const [undo, setUndo] = useState<{ itemIds: string[]; label: string } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 称重菜录入金额目标（null 不显示浮层） */
  const [weightTarget, setWeightTarget] = useState<{ order: Order; item: OrderItem } | null>(null);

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
    // 换桌/关浮层：清掉上一桌的保存态与撤销条，避免把动作落到别的桌上
    savingRef.current.clear();
    setSavingIds(new Set());
    clearUndo();
    lastDetailRef.current = null;
    setWeightTarget(null);
  }, [sessionId, clearUndo]);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  /**
   * 标记/撤销上菜：先本地乐观改这一行（点完立刻见效，不等网络），
   * 再逐行提交（不同行可并发）；失败时以服务端为准重新拉取，不整体回滚，
   * 避免并发点按时把别的行的结果一起冲掉。
   */
  const serveMutation = useMutation({
    mutationFn: (input: { itemIds: string[]; served: boolean }) => {
      if (!sessionId) throw new Error("桌台会话不存在");
      return posApi.setServedItems(sessionId, input);
    },
    onMutate: (input) => {
      markSaving(input.itemIds, true);
      const key = posKeys.sessionDetail(sessionId ?? "none");
      const prev = queryClient.getQueryData<TableSession>(key);
      if (prev) {
        const orders = patchItemsServed(
          prev.orders ?? [],
          input.itemIds,
          input.served,
          user?.name ?? null,
        );
        queryClient.setQueryData<TableSession>(key, {
          ...prev,
          orders,
          serving: mergeServing(prev.serving, orders),
        });
      }
    },
    onSuccess: (updated) => {
      lastDetailRef.current = updated;
      void queryClient.invalidateQueries({ queryKey: posKeys.sessions(updated.storeId) });
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: posKeys.sessionDetail(sessionId ?? "none") });
      Alert.alert("没有更新成功", readableError(err, "上菜状态保存失败，请重试"));
    },
    onSettled: (_updated, error, input) => {
      markSaving(input.itemIds, false);
      // 全部在途请求都结束且最后一次成功：用服务端最新详情收口（含审计字段）
      if (!error && savingRef.current.size === 0 && lastDetailRef.current?.id === sessionId) {
        queryClient.setQueryData(posKeys.sessionDetail(sessionId), lastDetailRef.current);
      }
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
  /** 整桌等叫按钮的忙碌态（上菜不再整表禁用，按行独立） */
  const busy = holdMutation.isPending;
  const canWriteServing =
    canFloor && detail !== null && detail.status !== "CLOSED" && detail.status !== "ABANDONED";
  // 待上菜拆成「当前可上」与「等叫中」：叫起前的等叫菜不能提交上菜，但仍计入桌台待上进度
  const { servable: pendingItems, held: heldPendingItems } = splitPendingServingItems(
    detail?.orders ?? [],
  );
  const hasHeldOrders = heldPendingItems.length > 0;

  /** 提交一次上菜/撤销：先给触感，再乐观更新，服务端返回后收口；上菜保留 6 秒撤销入口 */
  const runServe = (itemIds: string[], served: boolean, label?: string) => {
    if (!canWriteServing || itemIds.length === 0) return;
    if (served) serveMarkedTap();
    else {
      serveUndoTap();
      clearUndo();
    }
    serveMutation.mutate({ itemIds, served });
    if (served && label) showUndo({ itemIds, label });
  };

  /** 全部上齐（直接点按钮，或逐道点到最后一道）：必须确认，避免误清后厨大屏 */
  const confirmServeAll = (
    itemIds: string[],
    message: string,
    label: string,
    options?: { title?: string; confirmText?: string },
  ) => {
    if (!canWriteServing || itemIds.length === 0) return;
    Alert.alert(options?.title ?? "确认全部上齐", message, [
      { text: "取消", style: "cancel" },
      {
        text: options?.confirmText ?? "确认全部上齐",
        onPress: () => runServe(itemIds, true, label),
      },
    ]);
  };

  const handleServeAll = () => {
    if (!canWriteServing || pendingItems.length === 0) return;
    if (pendingItems.some(isPendingWeightItem)) {
      Alert.alert("请先录入称重金额", "有称重菜尚未录入称重金额，请先录入后再标记上菜。");
      return;
    }
    if (hasHeldOrders) {
      confirmServeAll(
        pendingItems.map((item) => item.id),
        `本桌还有 ${pendingItems.length} 道普通菜可标记已上；另有 ${heldPendingItems.length} 道等叫菜需先叫起。确认后只更新普通菜，等叫菜保持不动。`,
        `当前可上 ${pendingItems.length} 道菜`,
        { title: "确认标记已上", confirmText: "确认已上" },
      );
      return;
    }
    confirmServeAll(
      pendingItems.map((item) => item.id),
      `还有 ${serving.pending} 道菜未标记已上。确认后本桌变为「已上齐」，后厨大屏会移除本桌。`,
      `全部 ${pendingItems.length} 道菜`,
    );
  };

  /** 撤销上一次上菜（撤销条）：把那次提交的行走反向操作，后厨大屏重新显示 */
  const handleUndoLastServe = () => {
    if (!undo) return;
    runServe(undo.itemIds, false);
    clearUndo();
  };

  /** 本桌是否存在等叫中、尚未叫起且仍有待上菜的订单 */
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

  /** 点一行 = 标记这一行已上（只有可上菜且未上的行可点，方向单一，不会把已上的菜点回未上） */
  const handleServeItem = (item: OrderItem) => {
    if (!canWriteServing || savingIds.has(item.id)) return;
    if (isPendingWeightItem(item)) {
      Alert.alert("请先录入称重金额", `「${item.goodsName}」是称重菜，请先录入称重金额后再上菜。`);
      return;
    }
    // 等叫单在叫起前后厨不制作，驳回误触；正常由菜品行置灰拦截
    const ownerOrder = (detail?.orders ?? []).find((order) =>
      (order.items ?? []).some((row) => row.id === item.id),
    );
    if (ownerOrder && isOrderOnKitchenHold(ownerOrder)) return;
    if (pendingItems.length <= 1 && !hasHeldOrders) {
      // 最后一道未上的菜：等同「全部上齐」，仍先确认（后厨大屏会随即移除本桌）
      confirmServeAll(
        [item.id],
        `「${item.goodsName}」是最后一道未上的菜。确认后本桌变为「已上齐」，后厨大屏会移除本桌。`,
        `${itemLabel(item)}（最后一道）`,
      );
      return;
    }
    runServe([item.id], true, itemLabel(item));
  };

  /** 撤销已上：刻意的小按钮，点完照常给撤销条兜底 */
  const handleUndoServeItem = (item: OrderItem) => {
    if (!canWriteServing || savingIds.has(item.id)) return;
    runServe([item.id], false);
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
      ? `${zonePrefix}${detail.partySize} 人 · 已坐 ${formatDuration(detail.openedAt, now)} · ${detail.openedByName} 开台`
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
          <View className="items-center pt-2">
            <View className="bg-border h-1 w-10 rounded-full" />
          </View>

          {/* 头部：桌名 + 占用态 + 一行说清人数 / 已坐时长 / 开台人 */}
          <View className="flex-row items-start justify-between px-5 pb-2.5 pt-2">
            <View className="flex-1 pr-3">
              <View className="flex-row items-center gap-2">
                <Text
                  className="text-foreground text-[21px] font-bold tracking-tight"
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
              <Text className="text-muted-foreground mt-0.5 text-[12px]" numberOfLines={1}>
                {subtitle}
              </Text>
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
                      <View className="border-warning/30 bg-warning/10 mb-2.5 flex-row items-center gap-2 rounded-xl border px-3 py-2">
                        <Icon as={CircleAlert} size={14} className="text-warning" />
                        <Text className="text-foreground flex-1 text-[12px]">
                          已结账{detail.settledAt ? `（${formatClock(detail.settledAt)}）` : ""}
                          ，待清台；清台请到桌面收银台完成
                        </Text>
                      </View>
                    ) : null}

                    {/* 桌况卡：出餐进度与消费合并为一张卡；状态/待上数一行，操作按钮同排，省掉说明文字与重复徽标 */}
                    <View className="border-border/70 bg-background mb-3 overflow-hidden rounded-2xl border">
                      {serving.total > 0 ? (
                        <View className="px-3.5 pb-3 pt-3">
                          <View className="flex-row items-center justify-between gap-2">
                            <View className="flex-1">
                              <View className="flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <Text className="text-foreground text-[13px] font-semibold">
                                  出餐进度
                                </Text>
                                <Text
                                  className={`text-[13px] font-semibold ${
                                    serving.pending === 0
                                      ? "text-success"
                                      : serving.state === "HELD"
                                        ? "text-sky-600"
                                        : "text-primary"
                                  }`}
                                >
                                  {serving.pending > 0
                                    ? `待上 ${serving.pending} 道`
                                    : "已全部上齐"}
                                </Text>
                              </View>
                              <Text className="text-muted-foreground mt-0.5 text-[12px]">
                                已上 {serving.served}/{serving.total} 道
                                {hasHeldOrders ? ` · 等叫待上 ${heldPendingItems.length} 道` : ""}
                              </Text>
                            </View>
                            {canWriteServing &&
                            detail?.status === "OPEN" &&
                            serving.pending > 0 ? (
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
                            ) : null}
                          </View>
                          <View className="bg-muted mt-2 h-1.5 overflow-hidden rounded-full">
                            <View
                              className={`h-full rounded-full ${
                                serving.pending === 0
                                  ? "bg-success"
                                  : serving.state === "HELD"
                                    ? "bg-sky-500"
                                    : "bg-primary"
                              }`}
                              style={{
                                width: `${serving.total > 0 ? Math.round((serving.served / serving.total) * 100) : 0}%`,
                              }}
                            />
                          </View>
                        </View>
                      ) : null}

                      {/* 账单汇总：累计 / 已收 / 未收，紧贴在进度下方由分隔线区分 */}
                      <View
                        className={`flex-row px-3.5 py-2.5 ${
                          serving.total > 0 ? "border-border/60 border-t" : ""
                        }`}
                      >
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
                            <Text className={`mt-0.5 text-[15px] font-bold ${cell.cls}`}>
                              {cell.value}
                            </Text>
                          </View>
                        ))}
                      </View>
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
                            canWeigh={canWriteServing && order.status === "CREATED"}
                            savingIds={savingIds}
                            onServe={handleServeItem}
                            onUndoServe={handleUndoServeItem}
                            onWeigh={(targetOrder, item) =>
                              setWeightTarget({ order: targetOrder, item })
                            }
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

          {/* 底部：撤销条（6 秒）+「全部上齐」；长菜单逐道上菜时不用滚回顶部；等叫中无可上菜时不占位 */}
          {detail && canWriteServing && (undo || pendingItems.length > 0) ? (
            <View className="border-border/70 bg-card gap-2 border-t px-5 pt-3">
              {undo ? (
                <View
                  accessibilityLiveRegion="polite"
                  className="border-success/25 bg-success/10 flex-row items-center gap-2 rounded-2xl border px-3 py-1.5"
                >
                  <Icon as={CheckCircle2} size={15} className="text-success" />
                  <Text numberOfLines={1} className="text-foreground flex-1 text-[12px]">
                    已上 {undo.label}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`撤销上菜：${undo.label}`}
                    onPress={handleUndoLastServe}
                    className="border-border bg-card h-9 min-w-[56px] flex-row items-center justify-center gap-1 rounded-lg border px-2.5 active:opacity-80"
                  >
                    <Icon as={Undo2} size={13} className="text-foreground" />
                    <Text className="text-foreground text-[12px] font-semibold">撤销</Text>
                  </Pressable>
                </View>
              ) : null}

              {pendingItems.length > 0 ? (
                <Button
                  size="lg"
                  disabled={savingIds.size > 0}
                  onPress={handleServeAll}
                  accessibilityLabel={
                    hasHeldOrders
                      ? `标记当前可上的 ${pendingItems.length} 道菜已上`
                      : `全部上齐，待上 ${serving.pending} 道`
                  }
                >
                  <Icon as={CheckCircle2} size={17} className="text-primary-foreground" />
                  <Text>
                    {savingIds.size > 0
                      ? "保存中…"
                      : hasHeldOrders
                        ? `标记已上（当前可上 ${pendingItems.length} 道）`
                        : `全部上齐（待上 ${serving.pending} 道）`}
                  </Text>
                </Button>
              ) : null}
            </View>
          ) : null}
        </View>

        {weightTarget ? (
          <WeightEntrySheet
            order={weightTarget.order}
            item={weightTarget.item}
            onClose={() => setWeightTarget(null)}
            onSaved={(updatedOrder) => {
              setWeightTarget(null);
              Alert.alert(
                "已录入称重金额",
                `「${weightTarget.item.goodsName}」订单应收已更新为 ${formatMoney(updatedOrder.totalAmount)}`,
              );
              void queryClient.invalidateQueries({
                queryKey: posKeys.sessionDetail(sessionId ?? "none"),
              });
              void queryClient.invalidateQueries({
                queryKey: posKeys.sessions(updatedOrder.storeId),
              });
            }}
          />
        ) : null}
      </View>
    </Modal>
  );
}