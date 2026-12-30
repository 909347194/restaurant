import { useEffect, useRef, useState } from "react";

import { Text, View } from "@tarojs/components";
import Taro, { usePullDownRefresh, useRouter, stopPullDownRefresh } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import {
  CONSUMER_CALL_UP_LATER_LABEL,
  CONSUMER_CALL_UP_NOW_LABEL,
  consumerErrorMessage,
  consumerQueryKeys,
  countConsumerOrderStatuses,
  customerOrderStatusLabel,
  formatMoney,
  formatPricePerUnit,
  formatWeightQuantity,
  heldOrdersOf,
  isCalledUpAwaitingKitchen,
  isHeldOrder,
  isPendingWeight,
  orderPaymentHint,
  orderTimingNotice,
  sessionStatusLabel,
} from "@restaurant/consumer-core";
import {
  CONSUMER_WEIGHTED_PENDING_LABEL,
  ORDER_ADJUSTMENT_TYPE_LABELS,
  PAYMENT_METHOD_LABELS,
} from "@restaurant/shared/constants";
import type {
  ConsumerOrder,
  OrderAdjustmentType,
  PaymentMethod,
} from "@restaurant/shared";

import { Sheet } from "@restaurant/ui-react";

import { PageRoot } from "@/shared/ui/page-root";
import { ErrorView, LoadingView } from "@/shared/ui/states";
import { toast } from "@/shared/lib/toast";
import { consumerApi } from "@/shared/api";

import { useInvalidateOnShow, useSessionQueries } from "@/modules/session/use-session-queries";
import { ServiceButton } from "@/modules/session/components/service-button";

const STATUS_CLASS: Record<string, string> = {
  CREATED: "c-status-created",
  PAID: "c-status-paid",
  PREPARING: "c-status-preparing",
  COMPLETED: "c-status-completed",
  CANCELLED: "c-status-cancelled",
};

function orderStatusClass(order: ConsumerOrder): string {
  if (isHeldOrder(order)) return "c-status-held";
  if (isCalledUpAwaitingKitchen(order)) return "c-status-preparing";
  return STATUS_CLASS[order.status] ?? "c-status-cancelled";
}

function timeText(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function adjustmentLabel(type: string): string {
  return (ORDER_ADJUSTMENT_TYPE_LABELS as Record<string, string>)[type as OrderAdjustmentType] ?? type;
}

function paymentLabel(method: string | null): string {
  return method ? (PAYMENT_METHOD_LABELS as Record<string, string>)[method as PaymentMethod] ?? method : "";
}

export default function OrdersPage() {
  const { params } = useRouter();
  const sessionId = params.sessionId ?? "";
  const isSubmitted = params.submitted === "1";
  const queryClient = useQueryClient();

  const { hydrated, token, sessionQuery, session, orderable } = useSessionQueries(sessionId);
  const [refreshing, setRefreshing] = useState(false);
  const [calling, setCalling] = useState(false);
  const [callConfirmOpen, setCallConfirmOpen] = useState(false);
  const callingRef = useRef(false);
  const submittedHandledRef = useRef(false);

  /** 顾客自助起菜：直接让后厨开始制作，并同步到 App 现场与 KDS */
  async function requestCall(): Promise<void> {
    if (callingRef.current || !session || !token || session.status !== "OPEN") return;
    if (heldOrdersOf(session.orders).length === 0) return;
    callingRef.current = true;
    setCalling(true);
    try {
      const next = await consumerApi.callUpOrders(token);
      queryClient.setQueryData(consumerQueryKeys.session(sessionId), next);
      setCallConfirmOpen(false);
      const waitingPay =
        next.settings.orderTiming === "ON_PAY" &&
        next.orders.some((order) => isCalledUpAwaitingKitchen(order) && order.unpaidAmount > 0);
      toast(waitingPay ? "已解除稍后上菜，请到前台付款后开始制作" : "已通知后厨，立即开始制作");
    } catch (error) {
      toast(consumerErrorMessage(undefined, error instanceof Error ? error.message : undefined));
      void sessionQuery.refetch();
    } finally {
      callingRef.current = false;
      setCalling(false);
    }
  }

  useInvalidateOnShow(sessionId, true);

  useEffect(() => {
    if (!isSubmitted || submittedHandledRef.current) return;
    submittedHandledRef.current = true;
    // 提交成功提示已由购物车页给出；这里只刷新一次会话，避免重复 toast
    void sessionQuery.refetch();
  }, [isSubmitted, sessionQuery]);

  usePullDownRefresh(() => {
    if (!sessionId) {
      void stopPullDownRefresh();
      return;
    }
    void refresh().finally(() => {
      void stopPullDownRefresh();
    });
  });

  async function refresh(): Promise<void> {
    if (!sessionId || refreshing) return;
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: consumerQueryKeys.all(sessionId) });
      await sessionQuery.refetch();
    } finally {
      setRefreshing(false);
    }
  }

  function goMenu(): void {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      void Taro.navigateBack();
    } else {
      void Taro.redirectTo({ url: `/modules/menu/index?sessionId=${sessionId}` });
    }
  }

  if (!sessionId) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="缺少桌台会话"
          message="请从首页扫码进入点单"
          actionLabel="返回首页"
          onAction={() => void Taro.switchTab({ url: "/modules/home/index" })}
        />
      </PageRoot>
    );
  }

  if (!hydrated) {
    return (
      <PageRoot theme="CLASSIC">
        <LoadingView />
      </PageRoot>
    );
  }

  if (!token) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="用餐凭证已失效"
          message="请重新扫描桌上的二维码进入点单"
          actionLabel="重新扫码"
          onAction={() => void Taro.redirectTo({ url: "/modules/scan/index?expired=1" })}
        />
      </PageRoot>
    );
  }

  if (sessionQuery.isPending && !session) {
    return (
      <PageRoot theme="CLASSIC">
        <LoadingView text="正在加载本桌订单…" />
      </PageRoot>
    );
  }

  if ((sessionQuery.isError && !session) || !session) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="订单加载失败"
          message="请检查网络后重试"
          actionLabel="重新加载"
          onAction={() => void sessionQuery.refetch()}
        />
      </PageRoot>
    );
  }

  const orders: ConsumerOrder[] = session.orders;
  const heldOrders = heldOrdersOf(orders);
  const statusCounts = countConsumerOrderStatuses(orders);
  /** 稍后上菜中的轮次不计入「待制作 / 制作中」，避免与后厨实际进度不符 */
  const activeMakingCount = Math.max(
    0,
    statusCounts.active + statusCounts.preparing - heldOrders.length,
  );
  const payNotice =
    session.totals.unpaidAmount > 0 ? orderTimingNotice(session.settings.orderTiming) : null;

  const canRequestCall = session.status === "OPEN" && heldOrders.length > 0;
  /** 先付款后制作门店仍有未付等叫单：起菜后需先付款才会出餐 */
  const callNeedsPayment =
    session.settings.orderTiming === "ON_PAY" &&
    heldOrders.some((order) => order.unpaidAmount > 0);

  const serviceVisible = !!token && (session.status === "OPEN" || session.status === "SETTLED");

  return (
    <PageRoot theme={session.store} className="pb-32">
      <View className="px-4 pt-4">
        {/* 本桌账目主视觉 */}
        <View className="c-hero">
          <Text className="c-hero-watermark" style={{ right: "20rpx", bottom: "-48rpx", fontSize: "224rpx" }}>
            账
          </Text>
          <View className="relative">
            <View className="flex items-center justify-between gap-2">
              <Text className="c-eyebrow" style={{ color: "rgba(251, 246, 236, 0.58)" }}>
                Table Bill
              </Text>
              <View className="flex shrink-0 items-center gap-2">
                {serviceVisible ? (
                  <ServiceButton
                    sessionId={sessionId}
                    token={token}
                    storeId={session.storeId}
                  />
                ) : null}
                <View className="rounded-full border border-[rgba(251,246,236,0.35)] px-2.5 py-0.5">
                  <Text className="text-[22rpx] tracking-[0.04em] text-[var(--c-on-primary)]">
                    {sessionStatusLabel(session.status)}
                  </Text>
                </View>
              </View>
            </View>
            <Text className="mt-3 block text-[24rpx] tracking-[0.04em] text-[var(--c-on-primary)] opacity-70">
              {session.tableName} 桌 · {session.partySize} 人
            </Text>
            <Text className="mt-1 block text-[22rpx] tracking-[0.1em] text-[var(--c-on-primary)] opacity-55">
              本桌合计（净额）
            </Text>
            <Text className="c-serif mt-1 block text-[68rpx] font-semibold leading-tight tracking-tight text-[var(--c-on-primary)]">
              {formatMoney(session.totals.netAmount)}
            </Text>
            <View className="c-hero-rule my-3" />
            <View className="flex flex-wrap gap-x-5 gap-y-1 text-[24rpx] text-[var(--c-on-primary)]">
              <Text className="opacity-75">
                已付 <Text className="c-serif text-[28rpx] font-semibold opacity-100">{formatMoney(session.totals.paidAmount)}</Text>
              </Text>
              <Text className="opacity-75">
                待付 <Text className="c-serif text-[28rpx] font-semibold opacity-100">{formatMoney(session.totals.unpaidAmount)}</Text>
              </Text>
              {session.totals.adjustmentAmount > 0 ? (
                <Text className="opacity-75">
                  优惠/退款 <Text className="c-serif text-[28rpx] font-semibold opacity-100">-{formatMoney(session.totals.adjustmentAmount)}</Text>
                </Text>
              ) : null}
            </View>
          </View>
        </View>

        {payNotice ? (
          <View className="c-notice c-notice-warn mt-3">
            <Text className="text-[25rpx] leading-relaxed">{payNotice}</Text>
          </View>
        ) : null}

        <View className="mt-4 grid grid-cols-3 gap-2.5">
          <View className="c-card flex flex-col items-center px-2 py-3.5">
            <Text className="c-serif text-[40rpx] font-semibold leading-none">{orders.length}</Text>
            <Text className="mt-2 text-[22rpx] tracking-[0.03em] text-[var(--c-muted)]">已下单轮次</Text>
          </View>
          <View className="c-card flex flex-col items-center px-2 py-3.5">
            <Text className="c-serif text-[40rpx] font-semibold leading-none text-[var(--c-primary)]">
              {activeMakingCount}
            </Text>
            <Text className="mt-2 text-[22rpx] tracking-[0.03em] text-[var(--c-muted)]">待制作 / 制作中</Text>
          </View>
          <View className="c-card flex flex-col items-center px-2 py-3.5">
            <Text className="c-serif text-[40rpx] font-semibold leading-none">{statusCounts.done}</Text>
            <Text className="mt-2 text-[22rpx] tracking-[0.03em] text-[var(--c-muted)]">已完成</Text>
          </View>
        </View>

        {/* 稍后上菜提示：顾客可直接起菜，后厨立即开始制作并同步到 App 与 KDS */}
        {heldOrders.length > 0 && session.status === "OPEN" ? (
          <View className="c-card mt-4 overflow-hidden">
            <View className="flex items-start gap-3 p-4">
              <View className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] bg-[var(--c-surface-2)]">
                <Text className="c-serif text-[28rpx] font-semibold text-[var(--c-accent)]">候</Text>
              </View>
              <View className="min-w-0 flex-1">
                <Text className="c-serif block text-[30rpx] font-semibold">
                  有 {heldOrders.length} 轮菜品稍后上菜
                </Text>
                <Text className="mt-1 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                  后厨还没开始做。人齐了或想上菜时，直接点「可以上菜了」，后厨会立即开始制作。
                </Text>
              </View>
            </View>
            <View className="border-t border-[var(--c-border)] bg-[var(--c-surface-2)] px-4 py-3">
              {canRequestCall ? (
                <View
                  className={`c-press c-btn-primary ${calling ? "opacity-45" : ""}`}
                  onClick={() => {
                    if (!calling) setCallConfirmOpen(true);
                  }}
                >
                  <Text>{calling ? "正在通知后厨…" : "可以上菜了"}</Text>
                </View>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      <View className="mt-6 px-4">
        <View className="mb-3 flex items-center gap-2.5">
          <Text className="c-menu-section-title">订单明细</Text>
          <View className="c-menu-section-rule" />
          <View
            className={`c-press c-hit px-2 py-1 text-[23rpx] text-[var(--c-muted)] ${
              refreshing ? "opacity-40" : ""
            }`}
            onClick={() => {
              if (!refreshing) void refresh();
            }}
          >
            <Text>刷新</Text>
          </View>
        </View>

        {orders.length === 0 ? (
          <View className="flex flex-col items-center px-6 py-12 text-center">
            <View className="c-dish-placeholder h-[148rpx] w-[148rpx] rounded-full">
              <Text className="c-dish-seal relative z-10 text-[56rpx]">单</Text>
            </View>
            <Text className="c-serif mt-5 block text-[36rpx]">还没有下单</Text>
            <Text className="mt-2 block text-[24rpx] leading-relaxed tracking-[0.03em] text-[var(--c-muted)]">
              选好菜品并提交后，订单会显示在这里
            </Text>
            <View className="c-press c-btn-primary mt-6 w-[320rpx]" onClick={goMenu}>
              <Text>去点菜</Text>
            </View>
          </View>
        ) : (
          <View className="flex flex-col gap-3.5">
            {[...orders].reverse().map((order) => (
              <View
                key={order.orderId}
                className={`c-card overflow-hidden ${order.status === "CANCELLED" ? "opacity-70" : ""}`}
              >
                <View className="flex items-center justify-between gap-2 border-b border-[var(--c-border)] px-4 py-3">
                  <View className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <Text className="c-serif text-[31rpx] font-semibold">第 {order.roundNo} 轮</Text>
                    {order.isAddOn ? (
                      <View className="rounded-[10rpx] border border-[rgba(165,123,69,0.45)] px-2 py-0.5">
                        <Text className="text-[20rpx] tracking-[0.06em] text-[var(--c-accent)]">加菜</Text>
                      </View>
                    ) : null}
                    <Text className="text-[23rpx] text-[var(--c-muted)]">
                      {timeText(order.createdAt)}
                    </Text>
                  </View>
                  <View className={`c-status-chip ${orderStatusClass(order)}`}>
                    <Text>{customerOrderStatusLabel(order, session.settings.orderTiming)}</Text>
                  </View>
                </View>

                <View className="flex flex-col gap-3 px-4 py-3.5">
                  {order.items.map((item) => {
                    const optionText = [item.skuName, ...item.optionNames]
                      .filter(Boolean)
                      .join(" / ");
                    return (
                      <View key={item.id} className="flex items-start justify-between gap-3">
                        <View className="min-w-0 flex-1">
                          <Text
                            className={`c-serif block text-[29rpx] leading-snug ${
                              item.effectiveQuantity === 0 ? "line-through opacity-50" : ""
                            }`}
                          >
                            {item.goodsName}
                          </Text>
                          {optionText ? (
                            <Text className="mt-1 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                              {optionText}
                            </Text>
                          ) : null}
                          {item.pricingType === "WEIGHTED" ? (
                            <Text className="mt-1 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                              单价 {formatPricePerUnit(item.unitPrice, item.unit)} ·{" "}
                              {isPendingWeight(item)
                                ? CONSUMER_WEIGHTED_PENDING_LABEL
                                : `称重 ${formatWeightQuantity(item, item.unit)}`}
                            </Text>
                          ) : null}
                          {item.remark ? (
                            <Text className="mt-1 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                              备注：{item.remark}
                            </Text>
                          ) : null}
                          {item.voidedQuantity > 0 ? (
                            <View className="mt-1.5 inline-flex rounded-[8rpx] bg-[#f9e8e3] px-1.5 py-0.5">
                              <Text className="text-[21rpx] text-[#7c2b20]">
                                {item.effectiveQuantity === 0
                                  ? "已退整行"
                                  : `已退 ${item.voidedQuantity} 份`}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        <View className="shrink-0 text-right">
                          <Text
                            className={`block text-[27rpx] font-semibold ${
                              isPendingWeight(item) && item.effectiveQuantity > 0
                                ? "text-[var(--c-accent)]"
                                : "text-[var(--c-primary)]"
                            }`}
                          >
                            {item.effectiveQuantity <= 0
                              ? "¥0.00"
                              : isPendingWeight(item)
                                ? "待称重"
                                : formatMoney(item.effectiveAmount)}
                          </Text>
                          <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                            {item.effectiveQuantity <= 0
                              ? "已退"
                              : item.pricingType === "WEIGHTED"
                                ? isPendingWeight(item)
                                  ? "待称重"
                                  : `实称 ${formatWeightQuantity(item, item.unit)}`
                                : `×${item.effectiveQuantity}`}
                          </Text>
                        </View>
                      </View>
                    );
                  })}

                  {order.adjustments.length > 0 ? (
                    <>
                      <View className="h-px bg-[var(--c-border)]" />
                      {order.adjustments.map((adj, index) => (
                        <View
                          key={index}
                          className="flex items-center justify-between text-[23rpx] text-[#7c2b20]"
                        >
                          <Text>{adjustmentLabel(adj.type)}</Text>
                          <Text>-{formatMoney(adj.amount)}</Text>
                        </View>
                      ))}
                    </>
                  ) : null}
                </View>

                {orderPaymentHint(order, session.settings.orderTiming) ? (
                  <View className="border-t border-[#e4d2af] bg-[#f7efdd] px-4 py-2.5">
                    <Text className="text-[23rpx] leading-relaxed text-[#6b4e1c]">
                      {orderPaymentHint(order, session.settings.orderTiming)}
                    </Text>
                  </View>
                ) : null}

                <View className="flex items-center justify-between border-t border-[var(--c-border)] bg-[var(--c-surface-2)] px-4 py-3">
                  <View className="min-w-0 flex-1 pr-2">
                    <Text className="block truncate text-[22rpx] tracking-[0.02em] text-[var(--c-muted)]">
                      订单号 {order.orderNo.slice(-12)}
                    </Text>
                    {order.status !== "CANCELLED" && order.items.some(isPendingWeight) ? (
                      <Text className="mt-1 block text-[21rpx] text-[var(--c-accent)]">
                        含称重菜，金额待服务员称重录入
                      </Text>
                    ) : null}
                    {order.remark ? (
                      <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                        备注：{order.remark}
                      </Text>
                    ) : null}
                  </View>
                  <View className="flex shrink-0 items-baseline gap-1.5 text-right">
                    {order.status === "CANCELLED" ? (
                      <Text className="text-[23rpx] text-[var(--c-muted)]">已取消</Text>
                    ) : order.paidAmount > 0 && order.unpaidAmount <= 0 ? (
                      <>
                        <Text className="c-serif text-[30rpx] font-semibold text-[var(--c-primary)]">
                          {formatMoney(order.netAmount)}
                        </Text>
                        <Text className="text-[22rpx] text-[var(--c-muted)]">
                          已付{order.paymentMethod ? ` · ${paymentLabel(order.paymentMethod)}` : ""}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text className="c-serif text-[30rpx] font-semibold text-[var(--c-primary)]">
                          {formatMoney(order.netAmount)}
                        </Text>
                        <Text className="text-[22rpx] text-[#8a5a1e]">
                          {orderPaymentHint(order, session.settings.orderTiming)
                            ? "待前台付款"
                            : "待收款"}
                        </Text>
                      </>
                    )}
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}

        <View className="mt-5 border-t border-[var(--c-border)] pt-3.5">
          <Text className="text-[23rpx] leading-[1.8] tracking-[0.02em] text-[var(--c-muted)]">
            请以门店结账为准：用餐结束后请联系服务员收款；如需退菜、修改订单或帮助，可在顶部点「服务」联系服务员。
          </Text>
        </View>
      </View>

      {/* 底部操作：呼叫服务员统一收进顶部「服务」入口，底栏只保留主操作 */}
      <View className="c-bottom-bar c-safe-bottom fixed inset-x-0 bottom-0 z-30 px-4 pt-3">
        <View className="flex">
          {orderable ? (
            <View className="c-press c-btn-primary flex-1" onClick={goMenu}>
              <Text>继续加菜</Text>
            </View>
          ) : (
            <View
              className={`c-press c-btn-primary flex-1 ${refreshing ? "opacity-45" : ""}`}
              style={{ background: "var(--c-surface-2)", color: "var(--c-muted)" }}
              onClick={() => {
                if (!refreshing) void refresh();
              }}
            >
              <Text>
                {session.status === "SETTLED"
                  ? "已结账待清台"
                  : session.status === "OPEN"
                    ? "暂停接单中"
                    : "本次用餐已结束"}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* 起菜前确认：明确区分「继续稍后上菜」与「立即出餐」，避免误触 */}
      <Sheet
        open={callConfirmOpen}
        title="现在开始上菜？"
        onClose={() => setCallConfirmOpen(false)}
      >
        <View className="px-5 pb-6 pt-3">
          <Text className="block text-[27rpx] leading-[1.8] text-[var(--c-muted)]">
            {callNeedsPayment
              ? `本店为先付款后制作。点击「${CONSUMER_CALL_UP_NOW_LABEL}」会解除本桌 ${heldOrders.length} 轮菜品的稍后上菜；请先到前台付款，付款后后厨立即开始制作。`
              : `点击「${CONSUMER_CALL_UP_NOW_LABEL}」后，后厨会立即开始制作本桌 ${heldOrders.length} 轮菜品，并同步到后厨大屏和服务员端。`}
          </Text>
          <View className="mt-5 grid grid-cols-2 gap-3">
            <View
              className="c-press c-btn-secondary"
              onClick={() => {
                if (!calling) setCallConfirmOpen(false);
              }}
            >
              <Text>{CONSUMER_CALL_UP_LATER_LABEL}</Text>
            </View>
            <View
              className={`c-press c-btn-primary ${calling ? "opacity-45" : ""}`}
              onClick={() => {
                if (!calling) void requestCall();
              }}
            >
              <Text>{calling ? "正在出餐…" : CONSUMER_CALL_UP_NOW_LABEL}</Text>
            </View>
          </View>
        </View>
      </Sheet>
    </PageRoot>
  );
}
