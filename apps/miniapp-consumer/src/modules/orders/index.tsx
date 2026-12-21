import { useEffect, useRef, useState } from "react";

import { Text, View } from "@tarojs/components";
import Taro, { usePullDownRefresh, useRouter, stopPullDownRefresh } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import {
  consumerErrorMessage,
  consumerQueryKeys,
  countConsumerOrderStatuses,
  customerOrderStatusLabel,
  formatMoney,
  orderPaymentHint,
  orderTimingNotice,
  sessionStatusLabel,
} from "@restaurant/consumer-core";
import {
  ORDER_ADJUSTMENT_TYPE_LABELS,
  PAYMENT_METHOD_LABELS,
} from "@restaurant/shared/constants";
import type {
  ConsumerOrder,
  OrderAdjustmentType,
  PaymentMethod,
} from "@restaurant/shared";

import { Button } from "@restaurant/ui-react";

import { consumerApi, track } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";
import { ErrorView, LoadingView } from "@/shared/ui/states";

import { useInvalidateOnShow, useSessionQueries } from "@/modules/session/use-session-queries";

const STATUS_STYLE: Record<string, string> = {
  CREATED: "bg-amber-50 text-amber-700",
  PAID: "bg-sky-50 text-sky-700",
  PREPARING: "bg-violet-50 text-violet-700",
  COMPLETED: "bg-emerald-50 text-emerald-700",
  CANCELLED: "bg-gray-100 text-gray-500",
};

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
  const [callingStaff, setCallingStaff] = useState(false);
  const callingStaffRef = useRef(false);
  const submittedHandledRef = useRef(false);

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

  async function callStaff(): Promise<void> {
    if (callingStaffRef.current || !token || !sessionId) return;
    callingStaffRef.current = true;
    setCallingStaff(true);
    try {
      const result = await consumerApi.callStaff(token, {});
      toast(result.deduped ? "已提醒过服务员，请稍候" : "已通知服务员，请稍候", "success");
      track("call_staff", { deduped: result.deduped }, token);
    } catch (error) {
      toast(consumerErrorMessage(undefined, error instanceof Error ? error.message : undefined));
    } finally {
      callingStaffRef.current = false;
      setCallingStaff(false);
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
  const statusCounts = countConsumerOrderStatuses(orders);
  const payNotice =
    session.totals.unpaidAmount > 0 ? orderTimingNotice(session.settings.orderTiming) : null;

  return (
    <PageRoot theme={session.store} className="pb-32">
      {/* 汇总卡片 */}
      <View className="px-4 pt-4">
        <View
          className="relative overflow-hidden rounded-[52rpx] p-5"
          style={{ background: "linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))" }}
        >
          <View className="flex items-center justify-between">
            <Text className="text-[24rpx] font-medium opacity-70">
              {session.tableName} 桌 · {session.partySize} 人
            </Text>
            <Text className="rounded-full bg-white/60 px-2.5 py-0.5 text-[24rpx] font-semibold">
              {sessionStatusLabel(session.status)}
            </Text>
          </View>
          <Text className="mt-3 block text-[24rpx] opacity-70">本桌合计（净额）</Text>
          <Text className="mt-0.5 block text-[64rpx] font-bold leading-tight tracking-tight">
            {formatMoney(session.totals.netAmount)}
          </Text>
          <View className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[26rpx]">
            <Text>
              已付 <Text className="font-bold">{formatMoney(session.totals.paidAmount)}</Text>
            </Text>
            <Text>
              待付 <Text className="font-bold">{formatMoney(session.totals.unpaidAmount)}</Text>
            </Text>
            {session.totals.adjustmentAmount > 0 ? (
              <Text>
                优惠/退款 <Text className="font-bold">-{formatMoney(session.totals.adjustmentAmount)}</Text>
              </Text>
            ) : null}
          </View>
        </View>

        {payNotice ? (
          <View className="mt-3 rounded-2xl bg-amber-50 px-3.5 py-2.5">
            <Text className="text-[26rpx] leading-relaxed text-amber-800">{payNotice}</Text>
          </View>
        ) : null}

        <View className="mt-3 grid grid-cols-3 gap-2.5">
          <View className="c-card flex flex-col items-center px-3 py-3">
            <Text className="text-[38rpx] font-bold">{orders.length}</Text>
            <Text className="mt-0.5 text-[24rpx] text-[var(--c-muted)]">已下单轮次</Text>
          </View>
          <View className="c-card flex flex-col items-center px-3 py-3">
            <Text className="text-[38rpx] font-bold">
              {statusCounts.active + statusCounts.preparing}
            </Text>
            <Text className="mt-0.5 text-[24rpx] text-[var(--c-muted)]">待制作 / 制作中</Text>
          </View>
          <View className="c-card flex flex-col items-center px-3 py-3">
            <Text className="text-[38rpx] font-bold">{statusCounts.done}</Text>
            <Text className="mt-0.5 text-[24rpx] text-[var(--c-muted)]">已完成</Text>
          </View>
        </View>
      </View>

      {/* 订单轮次 */}
      <View className="mt-5 px-4">
        <View className="mb-3 flex items-center justify-between px-1">
          <Text className="text-[32rpx] font-bold">订单明细</Text>
          <Button
            variant="outline"
            size="sm"
            className="h-auto border-0 bg-[var(--c-surface)] px-3 py-1.5 text-[24rpx] font-medium text-muted-foreground shadow-sm"
            disabled={refreshing}
            onClick={() => {
              if (!refreshing) void refresh();
            }}
          >
            刷新
          </Button>
        </View>

        {orders.length === 0 ? (
          <View className="c-card flex flex-col items-center px-6 py-12 text-center">
            <View className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[44rpx] font-bold text-[var(--c-muted)]">
              <Text>单</Text>
            </View>
            <Text className="mt-3 block text-[30rpx] font-semibold">还没有下单</Text>
            <Text className="mt-1 block text-[26rpx] text-[var(--c-muted)]">
              选好菜品并提交后，订单会显示在这里
            </Text>
            <Button size="sm" className="mt-5 h-auto px-6 py-2.5 text-[28rpx]" onClick={goMenu}>
              去点菜
            </Button>
          </View>
        ) : (
          <View className="flex flex-col gap-3">
            {[...orders].reverse().map((order) => (
              <View
                key={order.orderId}
                className={`c-card overflow-hidden ${order.status === "CANCELLED" ? "opacity-75" : ""}`}
              >
                <View className="flex items-center justify-between border-b border-[var(--c-border)] px-4 py-3">
                  <View className="flex items-center gap-2">
                    <Text className="text-[28rpx] font-bold">第 {order.roundNo} 轮</Text>
                    {order.isAddOn ? (
                      <Text className="rounded-full bg-[var(--c-primary-weak)] px-2 py-0.5 text-[24rpx] font-medium text-[var(--c-primary)]">
                        加菜
                      </Text>
                    ) : null}
                    <Text className="text-[24rpx] text-[var(--c-muted)]">
                      {timeText(order.createdAt)}
                    </Text>
                  </View>
                  <Text
                    className={`rounded-full px-2.5 py-1 text-[24rpx] font-semibold ${
                      STATUS_STYLE[order.status] ?? "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {customerOrderStatusLabel(order, session.settings.orderTiming)}
                  </Text>
                </View>

                <View className="flex flex-col gap-2.5 px-4 py-3">
                  {order.items.map((item) => {
                    const optionText = [item.skuName, ...item.optionNames]
                      .filter(Boolean)
                      .join(" / ");
                    return (
                      <View key={item.id} className="flex items-start justify-between gap-3">
                        <View className="min-w-0 flex-1">
                          <Text
                            className={`block text-[28rpx] font-medium ${
                              item.effectiveQuantity === 0 ? "line-through opacity-50" : ""
                            }`}
                          >
                            {item.goodsName}
                          </Text>
                          {optionText ? (
                            <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
                              {optionText}
                            </Text>
                          ) : null}
                          {item.remark ? (
                            <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
                              备注：{item.remark}
                            </Text>
                          ) : null}
                          {item.voidedQuantity > 0 ? (
                            <Text className="mt-0.5 inline-block rounded bg-red-50 px-1.5 py-0.5 text-[24rpx] text-red-600">
                              {item.effectiveQuantity === 0
                                ? "已退整行"
                                : `已退 ${item.voidedQuantity} 份`}
                            </Text>
                          ) : null}
                        </View>
                        <View className="shrink-0 text-right">
                          <Text className="block text-[28rpx] font-semibold">
                            {item.effectiveQuantity > 0
                              ? formatMoney(item.effectiveAmount)
                              : "¥0.00"}
                          </Text>
                          <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
                            {item.effectiveQuantity > 0
                              ? `×${item.effectiveQuantity}`
                              : "已退"}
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
                          className="flex items-center justify-between text-[24rpx] text-red-600"
                        >
                          <Text>{adjustmentLabel(adj.type)}</Text>
                          <Text>-{formatMoney(adj.amount)}</Text>
                        </View>
                      ))}
                    </>
                  ) : null}
                </View>

                {orderPaymentHint(order, session.settings.orderTiming) ? (
                  <View className="border-t border-amber-100 bg-amber-50 px-4 py-2">
                    <Text className="text-[24rpx] font-medium text-amber-800">
                      {orderPaymentHint(order, session.settings.orderTiming)}
                    </Text>
                  </View>
                ) : null}

                <View className="flex items-center justify-between border-t border-[var(--c-border)] bg-[var(--c-surface-2)] px-4 py-2.5">
                  <View className="min-w-0 flex-1 pr-2">
                    <Text className="block truncate text-[24rpx] text-[var(--c-muted)]">
                      订单号 {order.orderNo.slice(-12)}
                    </Text>
                    {order.remark ? (
                      <Text className="mt-0.5 block truncate text-[24rpx] text-[var(--c-muted)]">
                        备注：{order.remark}
                      </Text>
                    ) : null}
                  </View>
                  <View className="shrink-0 text-right">
                    {order.status === "CANCELLED" ? (
                      <Text className="text-[24rpx] text-[var(--c-muted)]">已取消</Text>
                    ) : order.paidAmount > 0 && order.unpaidAmount <= 0 ? (
                      <>
                        <Text className="text-[26rpx] font-semibold">
                          {formatMoney(order.netAmount)}
                        </Text>
                        <Text className="ml-1 text-[24rpx] text-[var(--c-muted)]">
                          已付{order.paymentMethod ? ` · ${paymentLabel(order.paymentMethod)}` : ""}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text className="text-[26rpx] font-semibold">
                          {formatMoney(order.netAmount)}
                        </Text>
                        <Text className="ml-1 text-[24rpx] text-amber-600">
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

        <View className="mt-4 rounded-2xl bg-[var(--c-surface-2)] px-4 py-3">
          <Text className="text-[24rpx] leading-relaxed text-[var(--c-muted)]">
            请以门店结账为准：用餐结束后请联系服务员收款；如需退菜、修改订单或帮助，可呼叫服务员。
          </Text>
        </View>
      </View>

      {/* 底部操作 */}
      <View className="c-glass-header fixed inset-x-0 bottom-0 z-30 px-4 c-safe-bottom pt-3">
        <View className="flex gap-2.5">
          <Button
            variant="outline"
            className="h-auto shrink-0 border-0 bg-[var(--c-surface)] px-4 py-3.5 text-[26rpx] font-semibold text-[var(--c-primary)] shadow-sm"
            disabled={callingStaff}
            onClick={() => {
              if (!callingStaff) void callStaff();
            }}
          >
            {callingStaff ? "呼叫中…" : "呼叫服务员"}
          </Button>
          {orderable ? (
            <Button className="h-auto flex-1 py-3.5 text-[30rpx] shadow-lg" onClick={goMenu}>
              继续加菜
            </Button>
          ) : (
            <Button
              variant="secondary"
              className="h-auto flex-1 py-3.5 text-[28rpx] font-semibold"
              disabled={refreshing}
              onClick={() => {
                if (!refreshing) void refresh();
              }}
            >
              {session.status === "SETTLED"
                ? "已结账待清台"
                : session.status === "OPEN"
                  ? "暂停接单中"
                  : "本次用餐已结束"}
            </Button>
          )}
        </View>
      </View>
    </PageRoot>
  );
}