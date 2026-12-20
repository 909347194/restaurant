import { Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";

import { formatMoney, sessionOrderBlockReason, sessionStatusLabel } from "@restaurant/consumer-core";

import { scanAdapter } from "@/platform/scan";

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
    } catch {
      toast("已取消扫码");
    }
  }

  const cartCount = cartQuery.data?.itemCount ?? 0;

  return (
    <PageRoot theme={session?.store ?? "CLASSIC"} className="pb-10">
      <View className="px-4 pt-5">
        <Text className="block text-[24px] font-bold">点单</Text>
        <Text className="mt-1 block text-[13px] text-[var(--c-muted)]">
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
              className="relative overflow-hidden rounded-[28px] p-5"
              style={{ background: "linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))" }}
            >
              <View className="flex items-center justify-between">
                <Text className="text-[12px] font-medium opacity-70">当前桌台</Text>
                <Text className="rounded-full bg-white/60 px-2.5 py-0.5 text-[11px] font-semibold">
                  {sessionStatusLabel(session.status)}
                </Text>
              </View>
              <Text className="mt-2 block text-[22px] font-bold">{session.store.name}</Text>
              <Text className="mt-1 block text-[13px] opacity-75">
                {session.tableName}
                {session.zone ? ` · ${session.zone}` : ""} · {session.partySize} 人
              </Text>
              <View className="mt-4 flex items-end gap-4">
                <View>
                  <Text className="block text-[11px] opacity-70">本桌待付</Text>
                  <Text className="mt-0.5 block text-[22px] font-bold">
                    {formatMoney(session.totals.unpaidAmount)}
                  </Text>
                </View>
                <Text className="mb-1 text-[11px] opacity-70">
                  已下单 {session.orders.length} 轮
                </Text>
              </View>
            </View>
          </View>

          {!orderable ? (
            <View className="mx-4 mt-3 rounded-2xl bg-amber-50 px-3.5 py-2.5">
              <Text className="text-[12.5px] leading-relaxed text-amber-800">
                {sessionOrderBlockReason(session, "detail")}
              </Text>
            </View>
          ) : null}

          <View className="mt-4 px-4">
            <View
              className="c-press flex items-center justify-center rounded-full bg-[var(--c-primary)] py-3.5 shadow-lg"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/menu/index?sessionId=${session.id}` })
              }
            >
              <Text className="text-[15px] font-semibold text-[var(--c-on-primary)]">
                {orderable ? "进入菜单点单 / 继续加菜" : "查看菜单"}
              </Text>
            </View>
          </View>

          <View className="mt-3 grid grid-cols-2 gap-2.5 px-4">
            <View
              className="c-card c-press flex flex-col items-center py-4"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/cart/index?sessionId=${session.id}` })
              }
            >
              <Text className="text-[14px] font-semibold">购物车</Text>
              <Text className="mt-0.5 text-[11.5px] text-[var(--c-muted)]">
                {cartCount > 0 ? `${cartCount} 件待提交` : "暂无待提交菜品"}
              </Text>
            </View>
            <View
              className="c-card c-press flex flex-col items-center py-4"
              onClick={() =>
                void Taro.navigateTo({ url: `/modules/orders/index?sessionId=${session.id}` })
              }
            >
              <Text className="text-[14px] font-semibold">本桌订单</Text>
              <Text className="mt-0.5 text-[11.5px] text-[var(--c-muted)]">
                {session.orders.length > 0 ? `${session.orders.length} 轮已下单` : "尚未下单"}
              </Text>
            </View>
          </View>

          <View className="mt-4 px-4">
            <View
              className="c-press flex items-center justify-center rounded-full bg-[var(--c-surface)] py-3 shadow-sm"
              onClick={() => void handleScan()}
            >
              <Text className="text-[13.5px] font-medium">扫码换桌 / 新开一桌</Text>
            </View>
          </View>
        </>
      ) : (
        <>
          <View className="px-4 pt-6">
            <View className="c-card flex flex-col items-center px-6 py-10 text-center">
              <View className="flex h-24 w-24 items-center justify-center rounded-[28px] bg-[var(--c-primary-weak)] text-[40px] text-[var(--c-primary)]">
                <Text>⌗</Text>
              </View>
              <Text className="mt-5 block text-[18px] font-bold">还没有连接桌台</Text>
              <Text className="mt-2 block text-[13px] leading-relaxed text-[var(--c-muted)]">
                扫描桌上的二维码，选择就餐人数后即可开始点单；同桌伙伴扫同一张桌码会自动进入共享购物车。
              </Text>
              <View
                className="c-press mt-6 w-full rounded-full bg-[var(--c-primary)] py-3.5 shadow-lg"
                onClick={() => void handleScan()}
              >
                <Text className="text-[15px] font-semibold text-[var(--c-on-primary)]">
                  扫桌台二维码
                </Text>
              </View>
              <View
                className="c-press mt-3 w-full rounded-full bg-[var(--c-surface-2)] py-3"
                onClick={() => void Taro.switchTab({ url: "/modules/home/index" })}
              >
                <Text className="text-[13.5px] font-medium">浏览门店列表</Text>
              </View>
            </View>
          </View>

          <Text className="mt-6 block text-center text-[11.5px] text-[var(--c-muted)]">
            无需登录，扫码即可点单 · 微信登录后可查看历史订单
          </Text>
        </>
      )}
    </PageRoot>
  );
}