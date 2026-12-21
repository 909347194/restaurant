import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Clock, ReceiptText, RefreshCw, Users, X } from "lucide-react-native";
import type { Order, TableSession } from "@restaurant/shared";
import {
  ORDER_DINE_TYPE_LABELS,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  TABLE_SESSION_QUICK_PARTY_SIZES,
} from "@restaurant/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { formatMoney } from "@/src/shared/format/money";
import { posApi, posKeys } from "../api";
import { formatClock, formatDuration, readableError, shortOrderNo } from "../lib/format";
import { PayOrderSheet } from "./pay-order-sheet";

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
  storeId: string | null;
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

/** 单张订单卡片：行快照（规格/选项/备注/退菜划掉）+ 待收款时的收款入口 */
function OrderBlock({
  order,
  canPay,
  onPay,
}: {
  order: Order;
  canPay: boolean;
  onPay: (order: Order) => void;
}) {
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
          {canPay ? (
            <Button
              size="sm"
              accessibilityLabel={`收款 订单尾号${shortOrderNo(order.orderNo)}`}
              onPress={() => onPay(order)}
            >
              <Text>收款 {formatMoney(order.totalAmount)}</Text>
            </Button>
          ) : (
            <Text className="text-muted-foreground text-[11px]">需收银权限才能收款</Text>
          )}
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
 * 桌台详情浮层（门店 Tab 的「现场作业台」）。
 *
 * 只调用现有员工接口，四条动作：
 * - 空闲桌：选人数（1–12 快捷档）+ 备注 → 开台（POST /table-sessions，pos:floor:write）；
 * - 用餐中：看账单明细（GET /table-sessions/:id 带订单/行快照）→ 逐单收款（POST /orders/:id/pay，pos:cashier:write）→ 未收清零后「结账」（POST /table-sessions/:id/settle）；
 * - 待清台：清台（POST /table-sessions/:id/close）或重新开台（POST /table-sessions/:id/reopen，pos:floor:write）；
 * - 代客点单 / 加菜不在这里做：走底部「点单」Tab 的员工入口（方案设计中），这里只给出说明。
 *
 * 权限只做交互层隐藏/禁用，真正准入在后端路由 requirePermission + 数据范围。
 */
export function TableDetailSheet({
  visible,
  table,
  sessionId,
  storeId,
  now,
  onClose,
}: TableDetailSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const user = useSessionStore((state) => state.user);
  const queryClient = useQueryClient();
  const canFloor = canUsePos(user, "floor");
  const canCashier = canUsePos(user, "cashier");

  const [partySize, setPartySize] = useState(2);
  const [remark, setRemark] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"close" | "reopen" | null>(null);
  const [payOrder, setPayOrder] = useState<Order | null>(null);

  const tableId = table?.id ?? null;

  // 换桌即重置表单与提示（保留 "now" 不动）
  useEffect(() => {
    if (!tableId) return;
    setPartySize(2);
    setRemark("");
    setActionError(null);
    setNotice(null);
    setConfirming(null);
    setPayOrder(null);
  }, [tableId]);

  // 会话状态变化（开台成功/收款后 等）时收起确认条与收款浮层
  useEffect(() => {
    setConfirming(null);
    setNotice(null);
    setActionError(null);
  }, [sessionId]);

  const detailQuery = useQuery({
    queryKey: posKeys.sessionDetail(sessionId ?? "none"),
    queryFn: () => posApi.sessionDetail(sessionId as string),
    enabled: visible && Boolean(sessionId),
    staleTime: 5_000,
    refetchInterval: visible && sessionId ? 15_000 : false,
    retry: false,
  });

  const detail: TableSession | null = sessionId ? (detailQuery.data ?? null) : null;

  const refreshAfterWrite = useCallback(
    async (targetSessionId?: string | null) => {
      const tasks: Promise<unknown>[] = [
        queryClient.invalidateQueries({ queryKey: posKeys.sessions(storeId ?? "none") }),
      ];
      if (targetSessionId ?? sessionId) {
        tasks.push(
          queryClient.invalidateQueries({
            queryKey: posKeys.sessionDetail((targetSessionId ?? sessionId) as string),
          }),
        );
      }
      await Promise.all(tasks);
    },
    [queryClient, sessionId, storeId],
  );

  const openMutation = useMutation({
    mutationFn: () => {
      if (!table) throw new Error("桌台不存在");
      return posApi.createSession({
        tableId: table.id,
        partySize,
        remark: remark.trim() || undefined,
      });
    },
    onSuccess: async () => {
      setActionError(null);
      await refreshAfterWrite();
    },
    onError: (err) => setActionError(readableError(err, "开台失败，请稍后重试")),
  });

  const settleMutation = useMutation({
    mutationFn: () => {
      if (!sessionId) throw new Error("没有可结账的会话");
      return posApi.settleSession(sessionId);
    },
    onSuccess: async () => {
      setActionError(null);
      setNotice("已结账，待清台。清台后桌台恢复空闲，可接待下一桌。");
      await refreshAfterWrite();
    },
    onError: (err) => setActionError(readableError(err, "结账失败，请稍后重试")),
  });

  const closeMutation = useMutation({
    mutationFn: () => {
      if (!sessionId) throw new Error("没有可清台的会话");
      return posApi.closeSession(sessionId);
    },
    onSuccess: async () => {
      setActionError(null);
      setConfirming(null);
      await refreshAfterWrite();
      onClose();
    },
    onError: (err) => setActionError(readableError(err, "清台失败，请稍后重试")),
  });

  const reopenMutation = useMutation({
    mutationFn: () => {
      if (!sessionId) throw new Error("没有可重新开台的会话");
      return posApi.reopenSession(sessionId);
    },
    onSuccess: async () => {
      setActionError(null);
      setConfirming(null);
      setNotice("已重新开台，可继续加菜；加完请重新收款并结账。");
      await refreshAfterWrite();
    },
    onError: (err) => setActionError(readableError(err, "重新开台失败，请稍后重试")),
  });

  const busy =
    openMutation.isPending ||
    settleMutation.isPending ||
    closeMutation.isPending ||
    reopenMutation.isPending;

  const handlePaid = useCallback(
    (paid: Order) => {
      setPayOrder(null);
      setActionError(null);
      setNotice(`订单尾号 ${shortOrderNo(paid.orderNo)} 已收款 ${formatMoney(paid.totalAmount)}`);
      void refreshAfterWrite();
    },
    [refreshAfterWrite],
  );

  const partyOptions = useMemo(() => {
    const options: number[] = [...TABLE_SESSION_QUICK_PARTY_SIZES];
    if (table && table.capacity > 12 && !options.includes(table.capacity))
      options.push(table.capacity);
    return options;
  }, [table]);

  const handleClose = useCallback(() => {
    if (busy) return;
    onClose();
  }, [busy, onClose]);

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
      : "bg-primary/10 text-primary";

  const zonePrefix = table.zone ? `${table.zone} · ` : "";
  const subtitle = sessionId
    ? detail
      ? `${zonePrefix}${detail.partySize} 人 · ${formatClock(detail.openedAt)} 开台（${formatDuration(detail.openedAt, now)}）· ${detail.openedByName}`
      : `${zonePrefix}正在读取桌台会话…`
    : `${zonePrefix}${table.capacity} 座 · 空闲`;

  const orders = detail ? [...(detail.orders ?? [])].reverse() : [];
  const unpaidCount = detail?.unpaidCount ?? 0;
  const orderCount = detail?.orderCount ?? 0;

  const settleDisabled = busy || unpaidCount > 0 || orderCount === 0;
  const settleHint =
    unpaidCount > 0
      ? `还有 ${unpaidCount} 单待收款，请先逐单完成收款再结账。`
      : orderCount === 0
        ? "这桌还没有订单，暂无可结账账单。"
        : null;

  const bottomPad = Math.max(insets.bottom, 12) + 10;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <View className="flex-1 justify-end">
        <Pressable
          className="absolute inset-0 bg-black/40"
          accessibilityLabel="关闭桌台详情"
          onPress={handleClose}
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
              onPress={handleClose}
              className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
            >
              <Icon as={X} size={18} className="text-foreground" />
            </Pressable>
          </View>

          <ScrollView
            className="px-5"
            contentContainerStyle={{ paddingBottom: 10 }}
            keyboardShouldPersistTaps="handled"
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
                          。清台后桌台释放给下一桌；客人加菜可先「重新开台」。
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
                      <Text className="text-foreground text-[13px] font-semibold">订单明细</Text>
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
                            canPay={canCashier}
                            onPay={(target) => {
                              setActionError(null);
                              setNotice(null);
                              setPayOrder(target);
                            }}
                          />
                        ))}
                      </View>
                    )}
                  </>
                ) : null}
              </>
            ) : (
              <View className="gap-2">
                <Text className="text-muted-foreground text-[12px] leading-5">
                  {zonePrefix}
                  {table.capacity} 座空闲中。选好人数开台后即可看单、收款、结账；代客点单 /
                  加菜走底部「点单」Tab。
                </Text>
              </View>
            )}
          </ScrollView>

          {/* 底部操作区（常驻，不随列表滚动） */}
          <View className="border-border/70 border-t px-5 pt-3">
            {notice ? (
              <View className="bg-secondary mb-2.5 rounded-xl px-3 py-2">
                <Text className="text-primary text-[12px] font-medium">{notice}</Text>
              </View>
            ) : null}
            <InlineError message={actionError} className="mb-2.5 mt-0" />

            {!sessionId ? (
              <View>
                <View className="flex-row items-center justify-between">
                  <Text className="text-foreground text-[13px] font-semibold">就餐人数</Text>
                  <View className="flex-row items-center gap-1">
                    <Icon as={Users} size={13} className="text-muted-foreground" />
                    <Text className="text-muted-foreground text-[11px]">
                      已选 {partySize} 人 · {table.capacity} 座
                    </Text>
                  </View>
                </View>
                <View className="mt-2 flex-row flex-wrap gap-2">
                  {partyOptions.map((count) => {
                    const selected = count === partySize;
                    return (
                      <Pressable
                        key={count}
                        accessibilityRole="button"
                        accessibilityLabel={`${count} 人`}
                        accessibilityState={{ selected }}
                        disabled={!canFloor || busy}
                        onPress={() => {
                          setPartySize(count);
                          setActionError(null);
                        }}
                        className={`h-10 w-10 items-center justify-center rounded-xl active:opacity-80 ${
                          selected ? "bg-primary" : "bg-muted"
                        }`}
                      >
                        <Text
                          className={`text-[14px] font-semibold ${
                            selected ? "text-primary-foreground" : "text-foreground"
                          }`}
                        >
                          {count}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Input
                  className="mt-2.5"
                  placeholder="备注（选填，如：靠窗、有小孩）"
                  value={remark}
                  onChangeText={setRemark}
                  maxLength={200}
                  editable={canFloor && !busy}
                  accessibilityLabel="开台备注"
                />
                <Button
                  size="lg"
                  className="mt-3 self-stretch"
                  accessibilityLabel="开台"
                  disabled={!canFloor || busy}
                  onPress={() => {
                    setActionError(null);
                    openMutation.mutate();
                  }}
                >
                  <Text>{openMutation.isPending ? "正在开台…" : `开台 · ${partySize} 人`}</Text>
                </Button>
                {!canFloor ? (
                  <Text className="text-muted-foreground mt-2 text-center text-[11px]">
                    当前账号没有开台权限（需前厅 pos:floor:write）
                  </Text>
                ) : null}
              </View>
            ) : sessionStatus === "SETTLED" ? (
              <View>
                {confirming ? (
                  <View className="bg-muted rounded-2xl p-3">
                    <Text className="text-foreground text-[13px] leading-5">
                      {confirming === "close"
                        ? "确认清台？清台后桌台恢复空闲，可接待下一桌，不可撤销。"
                        : "确认重新开台？重新开台后可继续加菜，加完需重新收款并结账。"}
                    </Text>
                    <View className="mt-3 flex-row gap-2">
                      <Button
                        variant="outline"
                        className="flex-1"
                        disabled={busy}
                        onPress={() => setConfirming(null)}
                      >
                        <Text>取消</Text>
                      </Button>
                      <Button
                        variant={confirming === "close" ? "destructive" : "default"}
                        className="flex-1"
                        disabled={busy}
                        onPress={() => {
                          setActionError(null);
                          if (confirming === "close") closeMutation.mutate();
                          else reopenMutation.mutate();
                        }}
                      >
                        <Text>
                          {busy ? "处理中…" : confirming === "close" ? "确认清台" : "确认重新开台"}
                        </Text>
                      </Button>
                    </View>
                  </View>
                ) : (
                  <View>
                    <View className="flex-row gap-2">
                      {canFloor ? (
                        <Button
                          variant="outline"
                          className="flex-1"
                          accessibilityLabel="重新开台加菜"
                          disabled={busy}
                          onPress={() => {
                            setActionError(null);
                            setConfirming("reopen");
                          }}
                        >
                          <Text>重新开台 / 加菜</Text>
                        </Button>
                      ) : null}
                      {canCashier ? (
                        <Button
                          className="flex-1"
                          accessibilityLabel="清台"
                          disabled={busy}
                          onPress={() => {
                            setActionError(null);
                            setConfirming("close");
                          }}
                        >
                          <Text>清台</Text>
                        </Button>
                      ) : null}
                    </View>
                    {!canFloor && !canCashier ? (
                      <Text className="text-muted-foreground text-center text-[11px]">
                        当前账号没有重新开台 / 清台权限
                      </Text>
                    ) : null}
                  </View>
                )}
              </View>
            ) : (
              <View>
                {canCashier ? (
                  <>
                    <Button
                      size="lg"
                      className="self-stretch"
                      accessibilityLabel="结账"
                      disabled={settleDisabled}
                      onPress={() => {
                        setActionError(null);
                        setNotice(null);
                        settleMutation.mutate();
                      }}
                    >
                      <Text>
                        {settleMutation.isPending
                          ? "结账中…"
                          : unpaidCount > 0
                            ? `还有 ${unpaidCount} 单待收款`
                            : orderCount === 0
                              ? "尚未下单"
                              : "结账"}
                      </Text>
                    </Button>
                    {settleHint ? (
                      <Text className="text-muted-foreground mt-2 text-center text-[11px]">
                        {settleHint}
                      </Text>
                    ) : (
                      <Text className="text-muted-foreground mt-2 text-center text-[11px]">
                        结账后会话进入「待清台」，客人离店再清台。
                      </Text>
                    )}
                  </>
                ) : (
                  <Text className="text-muted-foreground text-center text-[12px]">
                    收款 / 结账需收银权限（pos:cashier:write）
                  </Text>
                )}
                <View className="mt-2.5 flex-row items-center justify-center gap-1">
                  <Icon as={Clock} size={11} className="text-muted-foreground" />
                  <Text className="text-muted-foreground text-[11px]">
                    加菜 / 代客点单：底部「点单」Tab → 堂食点单 → 选这桌
                  </Text>
                </View>
              </View>
            )}
          </View>
        </View>

        <PayOrderSheet order={payOrder} onClose={() => setPayOrder(null)} onPaid={handlePaid} />
      </View>
    </Modal>
  );
}
