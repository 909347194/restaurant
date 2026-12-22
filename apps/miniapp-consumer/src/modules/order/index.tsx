import { Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";

import { formatMoney, sessionOrderBlockReason, sessionStatusLabel } from "@restaurant/consumer-core";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { isScanCancelError, scanAdapter } from "@/platform/scan";

import { PLATFORM_TEXT } from "@/shared/config/env";
import { parseQrContent } from "@/shared/lib/scan";
import { toast } from "@/shared/lib/toast";
import { useGuestStore } from "@/shared/stores/guest";
import { PageRoot } from "@/shared/ui/page-root";
import { LoadingView } from "@/shared/ui/states";

import { useInvalidateOnShow, useSessionQueries } from "@/modules/session/use-session-queries";

/**
 * 「点单」Tab：当前桌会话入口。
 * 有桌会话时展示当前桌卡片与菜单/购物车/订单快捷入口（避免 Tab 反复跳转的死循环）；
 * 无会话时引导扫码，并保留门店列表入口（为外带/自取预留）。
 */
export default function OrderPage() {
  const currentSessionId = useGuestStore((state) => state.currentSessionId);
  const sessionId = currentSessionId ?? "";
  const { hydrated, session, cartQuery, orderable } = useSessionQueries(sessionId);

  useDidShow(() => {
    useGuestStore.getState().hydrateCurrent();
  });
  useInvalidateOnShow(sessionId, false);

  async function handleScan(): Promise<void> {
    try {
      const raw = await scanAdapter.scanQrCode();
      if (!parseQrContent(raw)) {
        toast("请扫描门店桌台二维码");
        return;
      }
      void Taro.navigateTo({ url: `/modules/scan/index?q=${encodeURIComponent(raw)}` });
    } catch (error) {
      toast(isScanCancelError(error) ? "已取消扫码" : "扫码失败，请重试");
    }
  }

  const cartCount = cartQuery.data?.itemCount ?? 0;

  return (
    <PageRoot theme={session?.store ?? "CLASSIC"} className="pb-10">
      <View className="px-4 pt-5">
        <Text className="c-eyebrow block">Order</Text>
        <Text className="c-serif mt-1.5 block text-[52rpx] leading-tight">点单</Text>
        <Text className="mt-2 block text-[25rpx] leading-relaxed tracking-[0.02em] text-[var(--c-muted)]">
          {session
            ? "本桌会话已连接，可随时进入菜单加菜或查看账单"
            : "到店入座后扫描桌台二维码，即可与同桌伙伴一起点单"}
        </Text>
      </View>

      {sessionId && !hydrated ? (
        <LoadingView text="正在恢复本桌会话…" />
      ) : sessionId && session ? (
        <>
          <View className="px-4 pt-5">
            <View className="c-hero">
              <Text className="c-hero-watermark" style={{ right: "16rpx", bottom: "-50rpx", fontSize: "230rpx" }}>
                桌
              </Text>
              <View className="relative">
                <View className="flex items-center justify-between">
                  <Text className="c-eyebrow" style={{ color: "rgba(251, 246, 236, 0.58)" }}>
                    Current Table
                  </Text>
                  <View className="rounded-full border border-[rgba(251,246,236,0.35)] px-2.5 py-0.5">
                    <Text className="text-[22rpx] tracking-[0.04em] text-[var(--c-on-primary)]">
                      {sessionStatusLabel(session.status)}
                    </Text>
                  </View>
                </View>
                <Text className="c-serif mt-3 block text-[44rpx] leading-tight text-[var(--c-on-primary)]">
                  {session.store.name}
                </Text>
                <Text className="mt-2 block text-[24rpx] tracking-[0.03em] text-[var(--c-on-primary)] opacity-75">
                  {session.tableName}
                  {session.zone ? ` · ${session.zone}` : ""} · {session.partySize} 人
                </Text>
                <View className="c-hero-rule my-4" />
                <View className="flex items-end justify-between gap-4">
                  <View>
                    <Text className="block text-[22rpx] tracking-[0.08em] text-[var(--c-on-primary)] opacity-60">
                      本桌待付
                    </Text>
                    <Text className="c-serif mt-1 block text-[52rpx] font-semibold leading-none text-[var(--c-on-primary)]">
                      {formatMoney(session.totals.unpaidAmount)}
                    </Text>
                  </View>
                  <Text className="pb-1 text-[23rpx] text-[var(--c-on-primary)] opacity-70">
                    已下单 {session.orders.length} 轮
                  </Text>
                </View>
              </View>
            </View>
          </View>

          {!orderable ? (
            <View className="c-notice c-notice-warn mx-4 mt-3">
              <Text className="text-[25rpx] leading-relaxed">
                {sessionOrderBlockReason(session, "detail")}
              </Text>
            </View>
          ) : null}

          <View className="mt-4 px-4">
            <View
              className="c-press c-btn-primary"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/menu/index?sessionId=${session.id}` })
              }
            >
              <Text>{orderable ? "进入菜单点单 · 继续加菜" : "查看菜单"}</Text>
            </View>
          </View>

          <View className="mt-4 flex flex-col border-y border-[var(--c-border)]">
            <View
              className="c-press flex items-center justify-between gap-3 border-b border-[var(--c-border)] py-3.5"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/cart/index?sessionId=${session.id}` })
              }
            >
              <View className="min-w-0">
                <Text className="c-serif block text-[30rpx]">购物车</Text>
                <Text className="mt-1 block text-[23rpx] text-[var(--c-muted)]">
                  {cartCount > 0 ? `${cartCount} 件待提交` : "暂无待提交菜品"}
                </Text>
              </View>
              <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
            </View>
            <View
              className="c-press flex items-center justify-between gap-3 py-3.5"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/orders/index?sessionId=${session.id}` })
              }
            >
              <View className="min-w-0">
                <Text className="c-serif block text-[30rpx]">本桌订单</Text>
                <Text className="mt-1 block text-[23rpx] text-[var(--c-muted)]">
                  {session.orders.length > 0 ? `${session.orders.length} 轮已下单` : "尚未下单"}
                </Text>
              </View>
              <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
            </View>
          </View>

          <View className="mt-5 px-4">
            <View
              className="c-press c-btn-secondary"
              onClick={() => void handleScan()}
            >
              <Text>扫码换桌 / 新开一桌</Text>
            </View>
          </View>
        </>
      ) : (
        <>
          <View className="px-4 pt-7">
            <View className="flex flex-col items-center px-4 py-8 text-center">
              <View className="c-dish-placeholder h-[176rpx] w-[176rpx] rounded-full">
                <GlyphIcon name="scan" className="relative z-10 text-[64rpx] text-[var(--c-primary)]" />
              </View>
              <Text className="c-serif mt-6 block text-[38rpx]">还没有连接桌台</Text>
              <Text className="mt-3 block text-[25rpx] leading-[1.8] tracking-[0.02em] text-[var(--c-muted)]">
                扫描桌上的二维码，选择就餐人数后即可开始点单；同桌伙伴扫同一张桌码会自动进入共享购物车。
              </Text>
              <View
                className="c-press c-btn-primary mt-7"
                onClick={() => void handleScan()}
              >
                <GlyphIcon name="scan" className="text-[32rpx]" />
                <Text>扫桌台二维码</Text>
              </View>
              <View
                className="c-press c-btn-secondary mt-3"
                onClick={() => void Taro.switchTab({ url: "/modules/home/index" })}
              >
                <Text>浏览门店列表</Text>
              </View>
            </View>
          </View>

          <Text className="mt-6 block px-8 text-center text-[22rpx] leading-relaxed tracking-[0.03em] text-[var(--c-muted)]">
            {PLATFORM_TEXT.orderFooterHint}
          </Text>
        </>
      )}
    </PageRoot>
  );
}
