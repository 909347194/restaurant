import { useEffect, useMemo, useState } from "react";

import { Image, Text, View } from "@tarojs/components";
import Taro, { useDidShow, usePullDownRefresh, stopPullDownRefresh } from "@tarojs/taro";
import { useQuery } from "@tanstack/react-query";
import {
  CONSUMER_MEMBER_QUERY_TIMING,
  consumerMemberQueryKeys,
  formatMoney,
  isCredentialExpired,
  themeColor,
} from "@restaurant/consumer-core";
import { CONSUMER_ORDER_STATUS_LABELS } from "@restaurant/shared/constants";

import { Badge, Button, Input } from "@restaurant/ui-react";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import defaultAvatar from "@/assets/avatar-default.png";

import { isScanCancelError, scanAdapter } from "@/platform/scan";
import { PLATFORM_TEXT } from "@/shared/config/env";

import { consumerApi } from "@/shared/api";
import { formatDateTime, orderItemsSummary } from "@/shared/lib/format";
import { toast } from "@/shared/lib/toast";
import { parseQrContent } from "@/shared/lib/scan";
import { useGuestStore } from "@/shared/stores/guest";
import { isMemberSessionValid, useMemberStore } from "@/shared/stores/member";
import { PageRoot } from "@/shared/ui/page-root";
import { EmptyView, ErrorView, LoadingView } from "@/shared/ui/states";

import { useMemberAuth } from "@/modules/member/use-member-auth";

export default function HomePage() {
  const [keyword, setKeyword] = useState("");
  const memberSession = useMemberStore((state) => state.session);
  const validMember = isMemberSessionValid(memberSession) ? memberSession : null;
  const { busy: authBusy, login: loginMember } = useMemberAuth();
  const currentSessionId = useGuestStore((state) => state.currentSessionId);
  const currentCredential = useGuestStore((state) =>
    state.currentSessionId ? state.credentials[state.currentSessionId] : undefined,
  );
  const hasCurrentSession = Boolean(
    currentSessionId &&
      currentCredential &&
      !isCredentialExpired(currentCredential.expiresAt),
  );

  const storesQuery = useQuery({
    queryKey: ["consumer-stores"],
    queryFn: () => consumerApi.listStores(),
    staleTime: 60_000,
  });

  const recentOrdersQuery = useQuery({
    queryKey: consumerMemberQueryKeys.orders(1, 2),
    queryFn: () => consumerApi.listMemberOrders(validMember!.token, { page: 1, pageSize: 2 }),
    enabled: Boolean(validMember?.token),
    staleTime: CONSUMER_MEMBER_QUERY_TIMING.ordersStaleMs,
    retry: false,
  });

  // 本地凭据未过期不代表桌会话还开着：重新进入首页时核验会话是否已结束
  const sessionProbe = useQuery({
    queryKey: ["consumer-home-session-probe", currentSessionId, currentCredential?.sessionToken],
    queryFn: () => consumerApi.getSession(currentCredential!.sessionToken),
    enabled: hasCurrentSession,
    staleTime: 0,
    retry: false,
  });
  const sessionEnded =
    sessionProbe.data?.status === "CLOSED" || sessionProbe.data?.status === "ABANDONED";
  const showCurrentSession = hasCurrentSession && !sessionEnded;

  useEffect(() => {
    if (sessionEnded && currentSessionId) {
      useGuestStore.getState().remove(currentSessionId);
    }
  }, [sessionEnded, currentSessionId]);

  const stores = storesQuery.data ?? [];
  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return stores;
    return stores.filter((store) =>
      [store.name, store.address ?? ""].some((text) => text.toLowerCase().includes(q)),
    );
  }, [keyword, stores]);

  useDidShow(() => {
    useGuestStore.getState().hydrateCurrent();
    useMemberStore.getState().hydrate();
  });

  usePullDownRefresh(() => {
    void Promise.all([
      storesQuery.refetch(),
      validMember ? recentOrdersQuery.refetch() : Promise.resolve(),
    ]).finally(() => {
      void stopPullDownRefresh();
    });
  });

  async function handleScan(): Promise<void> {
    try {
      const result = await scanAdapter.scanQrCode();
      if (!parseQrContent(result)) {
        toast("请扫描门店桌台二维码");
        return;
      }
      void Taro.navigateTo({ url: `/modules/scan/index?q=${encodeURIComponent(result)}` });
    } catch (error) {
      toast(isScanCancelError(error) ? "已取消扫码" : "扫码失败，请重试");
    }
  }

  return (
    <PageRoot theme="CLASSIC" className="pb-12">
      {/* 顶部：登录状态条（游客默认头像 + 平台用户占位，不做强制登录） */}
      <View className="flex items-center justify-between px-4 pb-3 pt-4">
        <View className="flex items-center gap-2.5">
          <Image
            src={defaultAvatar}
            mode="aspectFill"
            className="h-9 w-9 shrink-0 rounded-full border border-[var(--c-border)] bg-[var(--c-primary-weak)]"
          />
          <View>
            <Text className="c-serif block text-[29rpx]">
              {validMember?.nickname || PLATFORM_TEXT.defaultUserName}
            </Text>
            <Text className="mt-0.5 block text-[23rpx] tracking-[0.03em] text-[var(--c-muted)]">
              {validMember ? "已登录" : "游客模式 · 扫码即可点单"}
            </Text>
          </View>
        </View>
        {validMember ? null : (
          <Button
            variant="outline"
            size="sm"
            className="c-press h-auto rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-2 text-[24rpx] font-medium text-[var(--c-primary)]"
            loading={authBusy === "login"}
            onClick={() => void loginMember()}
          >
            {authBusy === "login" ? "登录中…" : PLATFORM_TEXT.loginAction}
          </Button>
        )}
      </View>

      {/* 主视觉：纸本食单 */}
      <View className="px-4 pt-2">
        <View className="c-hero px-6 pb-7 pt-7">
          <Text className="c-hero-watermark">膳</Text>
          <View className="relative">
            <Text className="c-eyebrow">Table Dining</Text>
            <Text className="c-serif mt-3 block text-[64rpx] leading-[1.18] tracking-[0.06em] text-[var(--c-on-primary)]">
              扫码点单
            </Text>
            <View className="c-hero-rule mt-3.5" />
            <Text
              className="mt-3.5 block max-w-[460rpx] text-[25rpx] leading-[1.8]"
              style={{ color: "rgba(251, 246, 236, 0.74)" }}
            >
              选择您所在的门店，或扫描桌台二维码，慢慢享用一餐。
            </Text>
            <View className="mt-6 flex flex-wrap items-center gap-2.5">
              <Button
                variant="secondary"
                className="inline-flex h-auto w-auto rounded-[24rpx] border-0 bg-[var(--c-on-primary)] px-4 py-3 text-[26rpx] font-semibold tracking-[0.06em] text-[var(--c-primary)] shadow-none"
                onClick={() => void handleScan()}
              >
                扫桌台二维码
              </Button>
              <Button
                variant="secondary"
                className="inline-flex h-auto w-auto rounded-[24rpx] border border-[rgba(251,246,236,0.4)] bg-[rgba(251,246,236,0.1)] px-4 py-3 text-[26rpx] font-semibold tracking-[0.04em] text-[var(--c-on-primary)] shadow-none"
                onClick={() => void Taro.navigateTo({ url: "/modules/store-contact/index" })}
              >
                联系门店
              </Button>
            </View>
            <Text className="mt-2.5 block text-[22rpx] leading-relaxed text-[var(--c-on-primary)] opacity-65">
              订座 · 包间 · 菜单咨询，可先在线联系门店
            </Text>
          </View>
        </View>
      </View>

      {/* 当前桌会话入口 */}
      {showCurrentSession ? (
        <View className="px-4 pt-4">
          <View
            className="c-card c-press flex items-center justify-between gap-3 px-4 py-3.5"
            onClick={() =>
              void Taro.navigateTo({ url: `/modules/menu/index?sessionId=${currentSessionId}` })
            }
          >
            <View className="flex min-w-0 items-center gap-3">
              <View className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
                <GlyphIcon name="bag" className="text-[30rpx]" />
              </View>
              <View className="min-w-0">
                <Text className="c-serif block text-[29rpx]">当前桌台 · 继续点单</Text>
                <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                  已连接本桌会话，可直接查看菜单与购物车
                </Text>
              </View>
            </View>
            <GlyphIcon name="chevron-right" className="shrink-0 text-[26rpx] text-[var(--c-muted)]" />
          </View>
        </View>
      ) : null}

      {/* 最近订单（仅登录后展示最近 2 条，完整历史在「我的订单」） */}
      {validMember ? (
        <View className="px-4 pt-6">
          <View className="mb-3 flex items-end justify-between px-1">
            <View>
              <Text className="c-eyebrow">Recent Orders</Text>
              <Text className="c-serif mt-2 block text-[36rpx] leading-none">最近订单</Text>
            </View>
            <View
              className="c-press flex items-center gap-0.5 pb-1 text-[24rpx] font-medium tracking-[0.04em] text-[var(--c-primary)]"
              onClick={() => void Taro.navigateTo({ url: "/modules/history/index" })}
            >
              <Text>全部订单</Text>
              <GlyphIcon name="chevron-right" className="text-[24rpx]" />
            </View>
          </View>
          {recentOrdersQuery.isPending ? (
            <View className="c-card px-4 py-4">
              <Text className="text-[24rpx] text-[var(--c-muted)]">正在加载最近订单…</Text>
            </View>
          ) : recentOrdersQuery.isError ? (
            <View
              className="c-card c-press px-4 py-4"
              onClick={() => void recentOrdersQuery.refetch()}
            >
              <Text className="text-[24rpx] text-[var(--c-muted)]">
                最近订单加载失败，点击重试
              </Text>
            </View>
          ) : (recentOrdersQuery.data?.items.length ?? 0) === 0 ? (
            <View className="c-card px-4 py-4">
              <Text className="text-[24rpx] text-[var(--c-muted)]">
                暂无历史订单，完成点单后可在这里快速查看
              </Text>
            </View>
          ) : (
            <View className="c-card overflow-hidden">
              {(recentOrdersQuery.data?.items ?? []).map((order, index) => (
                <View key={order.orderId}>
                  {index > 0 ? <View className="mx-4 h-px bg-[var(--c-border)]" /> : null}
                  <View
                    className="c-press flex items-center justify-between gap-3 px-4 py-3.5"
                    onClick={() => void Taro.navigateTo({ url: "/modules/history/index" })}
                  >
                    <View className="min-w-0 flex-1">
                      <View className="flex items-center gap-2">
                        <Text className="c-serif truncate text-[29rpx]">
                          {order.storeName}
                        </Text>
                        <Badge
                          variant="secondary"
                          className="shrink-0 rounded-[14rpx] border border-[var(--c-border)] bg-transparent px-2 py-0.5 text-[21rpx] font-medium text-[var(--c-muted)]"
                        >
                          {CONSUMER_ORDER_STATUS_LABELS[order.status]}
                        </Badge>
                      </View>
                      <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                        {order.tableNo ? `${order.tableNo} · ` : ""}
                        {formatDateTime(order.createdAt)}
                      </Text>
                      <Text className="mt-0.5 block truncate text-[23rpx] text-[var(--c-muted)]">
                        {orderItemsSummary(order.items, order.itemCount)}
                      </Text>
                    </View>
                    <Text className="c-serif shrink-0 text-[30rpx] font-semibold text-[var(--c-primary)]">
                      {formatMoney(order.netAmount)}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}

      {/* 搜索 */}
      <View className="px-4 pt-5">
        <View className="flex items-center gap-2.5 rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-2.5">
          <GlyphIcon name="search" className="shrink-0 text-[30rpx] text-[var(--c-muted)]" />
          <Input
            value={keyword}
            onInput={(event) => setKeyword(event.detail.value)}
            placeholder="搜索门店名称或地址"
            placeholderClass="c-input-placeholder"
            confirmType="search"
            className="h-auto min-w-0 flex-1 border-0 bg-transparent px-0 text-[32rpx] text-foreground"
          />
          {keyword ? (
            <View
              className="c-press c-hit flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--c-muted)]"
              onClick={() => setKeyword("")}
            >
              <GlyphIcon name="close" className="text-[28rpx]" />
            </View>
          ) : null}
        </View>
      </View>

      {/* 门店列表 */}
      <View className="mt-8 px-4">
        <View className="mb-4 flex items-end justify-between px-1">
          <View>
            <Text className="c-eyebrow">Restaurants</Text>
            <Text className="c-serif mt-2 block text-[44rpx] leading-none tracking-[0.05em]">选择门店</Text>
            <Text className="mt-2 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
              按门店查找，到店后扫描桌台二维码
            </Text>
          </View>
          {storesQuery.isSuccess ? (
            <Text className="shrink-0 pb-1 text-[22rpx] tracking-[0.12em] text-[var(--c-muted)]">
              共 {filtered.length} 家
            </Text>
          ) : null}
        </View>

        {storesQuery.isPending && stores.length === 0 ? (
          <LoadingView text="正在加载门店…" />
        ) : storesQuery.isError && stores.length === 0 ? (
          <ErrorView
            title="门店列表加载失败"
            message="请检查网络后重试"
            actionLabel="重新加载"
            onAction={() => void storesQuery.refetch()}
          />
        ) : filtered.length === 0 ? (
          <EmptyView
            title={keyword ? "没有匹配的门店" : "暂无开放扫码点单的门店"}
            message={
              keyword
                ? "换个关键词试试，或直接扫描桌台二维码"
                : "门店开启扫码点单后会显示在这里"
            }
          />
        ) : (
          <View className="flex flex-col gap-3">
            {filtered.map((store) => {
              const color = store.accentColor ?? themeColor(store.themePreset);
              return (
                <View
                  key={store.id}
                  className="c-card c-press flex items-center gap-4 px-4 py-4"
                  onClick={() => void Taro.navigateTo({ url: `/modules/store/index?storeId=${store.id}` })}
                >
                  {store.logoUrl ? (
                    <Image
                      src={store.logoUrl}
                      mode="aspectFill"
                      className="h-14 w-14 shrink-0 rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface-2)]"
                    />
                  ) : (
                    <View
                      className="c-seal-box h-14 w-14 shrink-0 rounded-[20rpx] text-[40rpx]"
                      style={{ color }}
                    >
                      <Text>{store.name.slice(0, 1)}</Text>
                    </View>
                  )}
                  <View className="min-w-0 flex-1">
                    <Text className="block text-[20rpx] font-medium tracking-[0.18em] text-[var(--c-accent)]">
                      {store.orderingEnabled ? "堂食 · 扫码点单" : "订座 · 联系门店"}
                      {store.orderingEnabled && store.inquiryEnabled ? " · 可联系门店" : ""}
                    </Text>
                    <Text className="c-serif mt-1.5 block line-clamp-1 text-[35rpx] leading-snug">
                      {store.name}
                    </Text>
                    <Text className="mt-2 block truncate text-[23rpx] text-[var(--c-muted)]">
                      {store.address || "地址待完善"}
                    </Text>
                    {store.businessHours ? (
                      <Text className="mt-1 block text-[23rpx] tracking-[0.03em] text-[var(--c-muted)]">
                        {store.businessHours}
                      </Text>
                    ) : null}
                  </View>
                  <View className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)]">
                    <GlyphIcon name="chevron-right" className="text-[24rpx] text-[var(--c-muted)]" />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <View className="mt-10 px-4">
        <View className="c-hairline" />
        <Text className="mt-5 block text-center text-[22rpx] tracking-[0.1em] text-[var(--c-muted)]">
          同桌多人可同时点单 · 购物车实时同步
        </Text>
      </View>
    </PageRoot>
  );
}
