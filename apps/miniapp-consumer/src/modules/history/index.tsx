import { useRef } from "react";

import { Text, View } from "@tarojs/components";
import Taro, { useDidShow, usePullDownRefresh, stopPullDownRefresh } from "@tarojs/taro";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  CONSUMER_MEMBER_QUERY_TIMING,
  consumerMemberQueryKeys,
  formatMoney,
  isCredentialExpired,
} from "@restaurant/consumer-core";
import {
  CONSUMER_ORDER_STATUS_LABELS,
} from "@restaurant/shared/constants";
import { consumerApi } from "@/shared/api";
import { PLATFORM_TEXT } from "@/shared/config/env";
import { formatDateTime, orderItemsSummary } from "@/shared/lib/format";
import { useGuestStore } from "@/shared/stores/guest";
import { isMemberSessionValid, useMemberStore } from "@/shared/stores/member";
import { PageRoot } from "@/shared/ui/page-root";
import { EmptyView, ErrorView, LoadingView } from "@/shared/ui/states";

const PAGE_SIZE = 10;

const STATUS_CLASS: Record<string, string> = {
  CREATED: "c-status-created",
  PAID: "c-status-paid",
  PREPARING: "c-status-preparing",
  COMPLETED: "c-status-completed",
  CANCELLED: "c-status-cancelled",
};

/**
 * 我的订单（历史订单）：
 * - 仅平台账号登录后可见（跨桌、跨店），只返回当前会员本人订单；
 * - 分页懒加载，下拉刷新第一页；登录过期由全局会员 401 处理清会员态后回到登录闸门。
 */
export default function HistoryPage() {
  const queryClient = useQueryClient();
  const firstShowRef = useRef(true);
  const memberSession = useMemberStore((state) => state.session);
  const validMember = isMemberSessionValid(memberSession) ? memberSession : null;
  const currentSessionId = useGuestStore((state) => state.currentSessionId);
  const currentCredential = useGuestStore((state) =>
    state.currentSessionId ? state.credentials[state.currentSessionId] : undefined,
  );

  const ordersQuery = useInfiniteQuery({
    queryKey: consumerMemberQueryKeys.orders(1, PAGE_SIZE),
    queryFn: ({ pageParam }) =>
      consumerApi.listMemberOrders(validMember!.token, {
        page: pageParam,
        pageSize: PAGE_SIZE,
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.page + 1 : undefined),
    enabled: Boolean(validMember?.token),
    staleTime: CONSUMER_MEMBER_QUERY_TIMING.ordersStaleMs,
    retry: false,
  });

  useDidShow(() => {
    useMemberStore.getState().hydrate();
    useGuestStore.getState().hydrateCurrent();
    if (firstShowRef.current) {
      firstShowRef.current = false;
      return;
    }
    if (validMember) {
      void queryClient.invalidateQueries({ queryKey: consumerMemberQueryKeys.all() });
    }
  });

  usePullDownRefresh(() => {
    if (!validMember) {
      void stopPullDownRefresh();
      return;
    }
    void ordersQuery.refetch().finally(() => {
      void stopPullDownRefresh();
    });
  });

  const hasCurrentSession = Boolean(
    currentSessionId &&
      currentCredential &&
      !isCredentialExpired(currentCredential.expiresAt),
  );
  const orders = ordersQuery.data?.pages.flatMap((page) => page.items) ?? [];

  function goScanOrCurrent(): void {
    if (hasCurrentSession) {
      void Taro.navigateTo({ url: `/modules/orders/index?sessionId=${currentSessionId}` });
    } else {
      void Taro.navigateTo({ url: "/modules/scan/index" });
    }
  }

  return (
    <PageRoot theme="CLASSIC" className="pb-10">
      <View className="px-4 pt-5">
        <Text className="c-eyebrow block">History</Text>
        <Text className="c-serif mt-1.5 block text-[52rpx] leading-tight">我的订单</Text>
        <Text className="mt-2 block text-[25rpx] leading-relaxed text-[var(--c-muted)]">
          {`按订单轮次倒序展示，${PLATFORM_TEXT.historyListHint}`}
        </Text>
      </View>

      {!validMember ? (
        <View className="px-4 pt-4">
          <EmptyView
            title="登录后查看历史订单"
            message={PLATFORM_TEXT.historyGuestMessage}
            actionLabel="去登录"
            onAction={() => void Taro.switchTab({ url: "/modules/profile/index" })}
            secondaryLabel={hasCurrentSession ? "查看当前桌订单" : "先去扫码点单"}
            onSecondary={goScanOrCurrent}
          />
        </View>
      ) : ordersQuery.isPending ? (
        <View className="px-4 pt-6">
          <LoadingView text="正在加载历史订单…" />
        </View>
      ) : ordersQuery.isError && orders.length === 0 ? (
        <View className="px-4 pt-6">
          <ErrorView
            title="历史订单加载失败"
            message="请检查网络后重试"
            actionLabel="重新加载"
            onAction={() => void ordersQuery.refetch()}
          />
        </View>
      ) : orders.length === 0 ? (
        <View className="px-4 pt-4">
          <EmptyView
            title="暂无历史订单"
            message={PLATFORM_TEXT.historyBindHint}
            actionLabel={hasCurrentSession ? "查看当前桌订单" : "去扫码点单"}
            onAction={goScanOrCurrent}
          />
        </View>
      ) : (
        <View className="px-4 pt-4">
          <View className="flex flex-col gap-3">
            {orders.map((order) => (
              <View key={order.orderId} className="c-card p-4">
                <View className="flex items-start justify-between gap-3">
                  <View className="min-w-0 flex-1">
                    <Text className="c-serif block truncate text-[32rpx] leading-snug">
                      {order.storeName}
                    </Text>
                    <Text className="mt-1.5 block text-[23rpx] tracking-[0.02em] text-[var(--c-muted)]">
                      {order.tableNo ? `${order.tableNo} · ` : ""}
                      {formatDateTime(order.createdAt)}
                    </Text>
                  </View>
                  <View className={`c-status-chip ${STATUS_CLASS[order.status] ?? "c-status-cancelled"}`}>
                    <Text>{CONSUMER_ORDER_STATUS_LABELS[order.status]}</Text>
                  </View>
                </View>

                <View className="mt-3.5 border-l-2 border-[rgba(165,123,69,0.4)] pl-3">
                  <Text className="block text-[25rpx] leading-relaxed text-[var(--c-text)]">
                    {orderItemsSummary(order.items, order.itemCount)}
                  </Text>
                </View>

                <View className="mt-3.5 flex items-end justify-between gap-3 border-t border-[var(--c-border)] pt-3">
                  <Text className="min-w-0 flex-1 truncate text-[22rpx] tracking-[0.02em] text-[var(--c-muted)]">
                    订单号 {order.orderNo}
                  </Text>
                  <View className="shrink-0 text-right">
                    <Text className="c-serif block text-[32rpx] font-semibold text-[var(--c-primary)]">
                      {formatMoney(order.netAmount)}
                    </Text>
                    {order.unpaidAmount > 0 && order.status !== "CANCELLED" ? (
                      <Text className="mt-1 block text-[22rpx] text-[#8a5a1e]">
                        待付 {formatMoney(order.unpaidAmount)}
                      </Text>
                    ) : order.paidAmount > 0 ? (
                      <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                        已付 {formatMoney(order.paidAmount)}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </View>
            ))}
          </View>

          {ordersQuery.hasNextPage ? (
            <View
              className={`c-press c-btn-secondary mt-4 ${ordersQuery.isFetchingNextPage ? "opacity-45" : ""}`}
              onClick={() => {
                if (!ordersQuery.isFetchingNextPage) void ordersQuery.fetchNextPage();
              }}
            >
              <Text>{ordersQuery.isFetchingNextPage ? "加载中…" : "加载更多"}</Text>
            </View>
          ) : (
            <Text className="mt-4 block text-center text-[24rpx] text-[var(--c-muted)]">
              已显示全部订单
            </Text>
          )}
        </View>
      )}
    </PageRoot>
  );
}
