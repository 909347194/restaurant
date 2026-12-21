import { Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";

import { formatMoney, sessionOrderBlockReason, sessionStatusLabel } from "@restaurant/consumer-core";

import { Button } from "@restaurant/ui-react";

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
        <Text className="block text-[48rpx] font-bold">点单</Text>
        <Text className="mt-1 block text-[26rpx] text-[var(--c-muted)]">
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
            <View
              className="relative overflow-hidden rounded-[56rpx] p-5"
              style={{ background: "linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))" }}
            >
              <View className="flex items-center justify-between">
                <Text className="text-[24rpx] font-medium opacity-70">当前桌台</Text>
                <Text className="rounded-full bg-white/60 px-2.5 py-0.5 text-[24rpx] font-semibold">
                  {sessionStatusLabel(session.status)}
                </Text>
              </View>
              <Text className="mt-2 block text-[44rpx] font-bold">{session.store.name}</Text>
              <Text className="mt-1 block text-[26rpx] opacity-75">
                {session.tableName}
                {session.zone ? ` · ${session.zone}` : ""} · {session.partySize} 人
              </Text>
              <View className="mt-4 flex items-end gap-4">
                <View>
                  <Text className="block text-[24rpx] opacity-70">本桌待付</Text>
                  <Text className="mt-0.5 block text-[44rpx] font-bold">
                    {formatMoney(session.totals.unpaidAmount)}
                  </Text>
                </View>
                <Text className="mb-1 text-[24rpx] opacity-70">
                  已下单 {session.orders.length} 轮
                </Text>
              </View>
            </View>
          </View>

          {!orderable ? (
            <View className="mx-4 mt-3 rounded-2xl bg-amber-50 px-3.5 py-2.5">
              <Text className="text-[26rpx] leading-relaxed text-amber-800">
                {sessionOrderBlockReason(session, "detail")}
              </Text>
            </View>
          ) : null}

          <View className="mt-4 px-4">
            <Button
              className="h-auto w-full py-3.5 text-[30rpx] shadow-lg"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/menu/index?sessionId=${session.id}` })
              }
            >
              {orderable ? "进入菜单点单 / 继续加菜" : "查看菜单"}
            </Button>
          </View>

          <View className="mt-3 grid grid-cols-2 gap-2.5 px-4">
            <View
              className="c-card c-press flex flex-col items-center py-4"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/cart/index?sessionId=${session.id}` })
              }
            >
              <Text className="text-[28rpx] font-semibold">购物车</Text>
              <Text className="mt-0.5 text-[24rpx] text-[var(--c-muted)]">
                {cartCount > 0 ? `${cartCount} 件待提交` : "暂无待提交菜品"}
              </Text>
            </View>
            <View
              className="c-card c-press flex flex-col items-center py-4"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/orders/index?sessionId=${session.id}` })
              }
            >
              <Text className="text-[28rpx] font-semibold">本桌订单</Text>
              <Text className="mt-0.5 text-[24rpx] text-[var(--c-muted)]">
                {session.orders.length > 0 ? `${session.orders.length} 轮已下单` : "尚未下单"}
              </Text>
            </View>
          </View>

          <View className="mt-4 px-4">
            <Button
              variant="outline"
              className="h-auto w-full border-0 bg-[var(--c-surface)] py-3 text-[28rpx] font-medium shadow-sm"
              onClick={() => void handleScan()}
            >
              扫码换桌 / 新开一桌
            </Button>
          </View>
        </>
      ) : (
        <>
          <View className="px-4 pt-6">
            <View className="c-card flex flex-col items-center px-6 py-10 text-center">
              <View className="flex h-24 w-24 items-center justify-center rounded-[56rpx] bg-[var(--c-primary-weak)] text-[80rpx] text-[var(--c-primary)]">
                <GlyphIcon name="scan" />
              </View>
              <Text className="mt-5 block text-[36rpx] font-bold">还没有连接桌台</Text>
              <Text className="mt-2 block text-[26rpx] leading-relaxed text-[var(--c-muted)]">
                扫描桌上的二维码，选择就餐人数后即可开始点单；同桌伙伴扫同一张桌码会自动进入共享购物车。
              </Text>
              <Button
                className="mt-6 h-auto w-full py-3.5 text-[30rpx] shadow-lg"
                onClick={() => void handleScan()}
              >
                扫桌台二维码
              </Button>
              <Button
                variant="secondary"
                className="mt-3 h-auto w-full py-3 text-[28rpx] font-medium"
                onClick={() => void Taro.switchTab({ url: "/modules/home/index" })}
              >
                浏览门店列表
              </Button>
            </View>
          </View>

          <Text className="mt-6 block text-center text-[24rpx] text-[var(--c-muted)]">
            {PLATFORM_TEXT.orderFooterHint}
          </Text>
        </>
      )}
    </PageRoot>
  );
}