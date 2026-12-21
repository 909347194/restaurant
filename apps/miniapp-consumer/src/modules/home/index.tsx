import { useMemo, useState } from "react";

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
import {
  CONSUMER_ORDER_STATUS_LABELS,
  CONSUMER_THEME_PRESET_LABELS,
} from "@restaurant/shared/constants";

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
    <PageRoot theme="CLASSIC" className="pb-10">
      {/* 顶部：登录状态条（游客默认头像 + 平台用户占位，不做强制登录） */}
      <View className="flex items-center justify-between px-4 pb-3 pt-4">
        <View className="flex items-center gap-2.5">
          <Image
            src={defaultAvatar}
            mode="aspectFill"
            className="h-9 w-9 shrink-0 rounded-full bg-[var(--c-primary-weak)]"
          />
          <View>
            <Text className="block text-[28rpx] font-semibold">
              {validMember?.nickname || PLATFORM_TEXT.defaultUserName}
            </Text>
            <Text className="block text-[24rpx] text-[var(--c-muted)]">
              {validMember ? "已登录" : "游客模式 · 扫码即可点单"}
            </Text>
          </View>
        </View>
        {validMember ? null : (
          <Button
            size="sm"
            className="h-auto px-3.5 py-1.5 text-[24rpx] shadow-sm"
            loading={authBusy === "login"}
            onClick={() => void loginMember()}
          >
            {authBusy === "login" ? "登录中…" : PLATFORM_TEXT.loginAction}
          </Button>
        )}
      </View>

      {/* 品牌头图 + 扫码主入口 */}
      <View className="px-4 pt-1">
        <View
          className="relative overflow-hidden rounded-[56rpx] px-6 pb-7 pt-8"
          style={{ background: "linear-gradient(145deg, var(--c-hero-from), var(--c-hero-to))" }}
        >
          <View className="relative">
            <View className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--c-primary)] text-[48rpx] text-[var(--c-on-primary)] shadow-lg">
              <GlyphIcon name="scan" />
            </View>
            <Text className="mt-5 block text-[52rpx] font-bold leading-tight text-[var(--c-text)]">
              扫码点单
            </Text>
            <Text className="mt-2 block max-w-[500rpx] text-[26rpx] leading-relaxed text-[var(--c-text)]">
              选择您所在的门店，或直接扫描桌台上的二维码，开始自助点餐
            </Text>
            <Button className="mt-5 h-auto px-5 py-2.5 text-[28rpx] shadow-lg" onClick={() => void handleScan()}>
              扫桌台二维码
            </Button>
          </View>
        </View>
      </View>

      {/* 当前桌会话入口 */}
      {hasCurrentSession ? (
        <View className="px-4 pt-4">
          <View
            className="c-card c-press flex items-center justify-between px-4 py-3.5"
            onClick={() =>
              void Taro.navigateTo({ url: `/modules/menu/index?sessionId=${currentSessionId}` })
            }
          >
            <View className="min-w-0">
              <Text className="block text-[28rpx] font-semibold">当前桌台 · 继续点单</Text>
              <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
                已连接本桌会话，可直接查看菜单与购物车
              </Text>
            </View>
            <View className="flex shrink-0 items-center gap-0.5 text-[26rpx] font-semibold text-[var(--c-primary)]">
              <Text>进入菜单</Text>
              <GlyphIcon name="chevron-right" className="text-[24rpx]" />
            </View>
          </View>
        </View>
      ) : null}

      {/* 最近订单（仅登录后展示最近 2 条，完整历史在「我的订单」） */}
      {validMember ? (
        <View className="px-4 pt-4">
          <View className="mb-2 flex items-center justify-between px-1">
            <Text className="text-[30rpx] font-bold">最近订单</Text>
            <View
              className="c-press flex items-center gap-0.5 text-[24rpx] font-medium text-[var(--c-primary)]"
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
                        <Text className="truncate text-[28rpx] font-semibold">
                          {order.storeName}
                        </Text>
                        <Badge variant="secondary" className="shrink-0 px-2 py-0.5 text-[24rpx] text-muted-foreground">
                          {CONSUMER_ORDER_STATUS_LABELS[order.status]}
                        </Badge>
                      </View>
                      <Text className="mt-1 block truncate text-[24rpx] text-[var(--c-muted)]">
                        {order.tableNo ? `${order.tableNo} · ` : ""}
                        {formatDateTime(order.createdAt)}
                      </Text>
                      <Text className="mt-0.5 block truncate text-[24rpx] text-[var(--c-muted)]">
                        {orderItemsSummary(order.items, order.itemCount)}
                      </Text>
                    </View>
                    <Text className="shrink-0 text-[28rpx] font-bold">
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
        <View className="flex items-center gap-2 rounded-2xl bg-[var(--c-surface)] px-3.5 py-2 shadow-sm">
          <GlyphIcon name="search" className="shrink-0 text-[32rpx] text-[var(--c-muted)]" />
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
              <GlyphIcon name="close" className="text-[32rpx]" />
            </View>
          ) : null}
        </View>
      </View>

      {/* 门店列表 */}
      <View className="mt-6 px-4">
        <View className="mb-3 flex items-end justify-between px-1">
          <View>
            <Text className="block text-[34rpx] font-bold">选择门店</Text>
            <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
              按品牌 / 门店查找，到店后扫码点单
            </Text>
          </View>
          {storesQuery.isSuccess ? (
            <Text className="text-[24rpx] text-[var(--c-muted)]">共 {filtered.length} 家</Text>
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
                  className="c-card c-press flex items-center gap-3.5 p-4"
                  onClick={() => void Taro.navigateTo({ url: `/modules/store/index?storeId=${store.id}` })}
                >
                  {store.logoUrl ? (
                    <Image
                      src={store.logoUrl}
                      mode="aspectFill"
                      className="h-14 w-14 shrink-0 rounded-2xl bg-[var(--c-surface-2)]"
                    />
                  ) : (
                    <View
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-[40rpx] font-bold text-white shadow-sm"
                      style={{ background: color }}
                    >
                      <Text>{store.name.slice(0, 1)}</Text>
                    </View>
                  )}
                  <View className="min-w-0 flex-1">
                    <Text className="block line-clamp-2 text-[30rpx] font-semibold leading-snug">
                      {store.name}
                    </Text>
                    <View className="mt-1 flex">
                      <Badge
                        variant="secondary"
                        className="shrink-0 px-2 py-0.5 text-[24rpx]"
                        style={{ color, background: `${color}18` }}
                      >
                        {CONSUMER_THEME_PRESET_LABELS[store.themePreset]}
                      </Badge>
                    </View>
                    <Text className="mt-1 block truncate text-[24rpx] text-[var(--c-muted)]">
                      {store.address || "地址待完善"}
                    </Text>
                    {store.businessHours ? (
                      <Text className="mt-0.5 block text-[24rpx] text-[var(--c-muted)]">
                        {store.businessHours}
                      </Text>
                    ) : null}
                  </View>
                  <View className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-surface-2)]">
                    <GlyphIcon name="chevron-right" className="text-[28rpx] text-[var(--c-muted)]" />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <Text className="mt-8 block text-center text-[24rpx] text-[var(--c-muted)]">
        同桌多人可同时点单，购物车共享 · 请以门店结账为准
      </Text>
    </PageRoot>
  );
}