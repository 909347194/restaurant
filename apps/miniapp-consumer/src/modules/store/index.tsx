import { useEffect } from "react";

import { Image, Text, View } from "@tarojs/components";
import Taro, { useRouter } from "@tarojs/taro";
import { useQuery } from "@tanstack/react-query";
import { readableOn, themeColor } from "@restaurant/consumer-core";
import { themeAdapter } from "@/platform/theme";
import { GlyphIcon } from "@/shared/ui/glyph-icon";

import { consumerApi } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";
import { ErrorView, LoadingView } from "@/shared/ui/states";

export default function StorePreviewPage() {
  const { params } = useRouter();
  const storeId = params.storeId ?? "";
  /** 从桌台会话内进入（菜单页点门店名 / 在线咨询未开启跳转）：底部操作改为返回，不展示扫码点单 */
  const inSession = params.inSession === "1";

  const storeQuery = useQuery({
    queryKey: ["consumer-store", storeId],
    queryFn: () => consumerApi.getStore(storeId),
    enabled: Boolean(storeId),
    retry: false,
  });
  const store = storeQuery.data ?? null;

  useEffect(() => {
    if (!store) return;
    void Taro.setNavigationBarTitle({ title: store.name });
    const primary = store.accentColor ?? themeColor(store.themePreset);
    themeAdapter.apply({
      navigationBarBackgroundColor: primary,
      navigationBarTextStyle: readableOn(primary) === "#ffffff" ? "white" : "black",
      backgroundColor: "#f4efe6",
    });
  }, [store]);

  function handleScan(): void {
    void Taro.navigateTo({ url: "/modules/scan/index" });
  }

  function callStore(phone: string): void {
    void Taro.makePhoneCall({ phoneNumber: phone });
  }

  if (!storeId) {
    return (
      <PageRoot theme="CLASSIC">
        <ErrorView
          title="缺少门店参数"
          message="请返回首页重新选择门店"
          actionLabel="返回首页"
          onAction={() => void Taro.switchTab({ url: "/modules/home/index" })}
        />
      </PageRoot>
    );
  }

  return (
    <PageRoot theme={store ?? "CLASSIC"} className="pb-32">
      {storeQuery.isPending ? (
        <LoadingView text="正在加载门店信息…" className="pt-24" />
      ) : storeQuery.isError || !store ? (
        <ErrorView
          title="未找到该门店"
          message="门店可能已停业，请返回选择其他门店"
          actionLabel="重新加载"
          onAction={() => void storeQuery.refetch()}
          secondaryLabel="选择其他门店"
          onSecondary={() => void Taro.switchTab({ url: "/modules/home/index" })}
        />
      ) : (
        <>
          <View className="px-4 pt-4">
            <View className="c-hero relative min-h-[400rpx] overflow-hidden p-6">
              {store.coverUrl ? (
                <>
                  <Image
                    src={store.coverUrl}
                    mode="aspectFill"
                    className="absolute inset-0 h-full w-full"
                  />
                  <View
                    className="absolute inset-0"
                    style={{
                      background:
                        "linear-gradient(160deg, rgba(24,18,14,0.38), rgba(24,18,14,0.72))",
                    }}
                  />
                </>
              ) : (
                <Text
                  className="c-hero-watermark"
                  style={{ right: "16rpx", bottom: "-56rpx", fontSize: "240rpx" }}
                >
                  {store.name.slice(0, 1)}
                </Text>
              )}
              <View className="relative flex items-center gap-4">
                {store.logoUrl ? (
                  <Image
                    src={store.logoUrl}
                    mode="aspectFill"
                    className="h-[128rpx] w-[128rpx] shrink-0 rounded-[32rpx] border-2 border-[rgba(251,246,236,0.35)] bg-[var(--c-surface)]"
                  />
                ) : (
                  <View className="flex h-[128rpx] w-[128rpx] shrink-0 items-center justify-center rounded-[32rpx] border-2 border-[rgba(251,246,236,0.35)] bg-[rgba(251,246,236,0.08)]">
                    <Text className="c-serif text-[58rpx] text-[var(--c-on-primary)]">
                      {store.name.slice(0, 1)}
                    </Text>
                  </View>
                )}
                <View className="min-w-0 flex-1">
                  <Text className="c-eyebrow block" style={{ color: "rgba(251,246,236,0.6)" }}>
                    Store
                  </Text>
                  <Text className="c-serif mt-2 block text-[46rpx] leading-snug text-[var(--c-on-primary)]">
                    {store.name}
                  </Text>
                  {store.heroTitle ? (
                    <Text className="mt-2 block text-[25rpx] leading-relaxed tracking-[0.03em] text-[var(--c-on-primary)] opacity-80">
                      {store.heroTitle}
                    </Text>
                  ) : null}
                </View>
              </View>
            </View>
          </View>

          {!store.orderingEnabled ? (
            <View className="c-notice c-notice-warn mx-4 mt-4">
              <Text className="text-[25rpx] leading-relaxed">
                本店暂未开放扫码点单，请直接联系门店服务员点餐；
                {store.inquiryEnabled ? "订座、包间或菜单问题可点击下方「联系门店」在线咨询。" : "如需了解营业信息可先致电门店。"}
              </Text>
            </View>
          ) : null}

          <View className="mt-6 px-4">
            <View className="mb-3 flex items-center gap-2.5">
              <Text className="c-serif text-[30rpx] font-semibold tracking-[0.04em]">门店信息</Text>
              <View className="c-menu-section-rule" />
            </View>
            <View className="c-card p-4">
              <View className="flex flex-col gap-3 text-[26rpx]">
                <View className="flex gap-3">
                  <Text className="w-[120rpx] shrink-0 text-[23rpx] tracking-[0.06em] text-[var(--c-muted)]">地址</Text>
                  <Text className="flex-1 leading-relaxed">{store.address || "地址待完善"}</Text>
                </View>
                {store.businessHours ? (
                  <View className="flex gap-3 border-t border-[var(--c-border)] pt-3">
                    <Text className="w-[120rpx] shrink-0 text-[23rpx] tracking-[0.06em] text-[var(--c-muted)]">营业时间</Text>
                    <Text className="flex-1 leading-relaxed">{store.businessHours}</Text>
                  </View>
                ) : null}
                {store.phone ? (
                  <View className="flex gap-3 border-t border-[var(--c-border)] pt-3">
                    <Text className="w-[120rpx] shrink-0 text-[23rpx] tracking-[0.06em] text-[var(--c-muted)]">电话</Text>
                    <Text className="flex-1 leading-relaxed">{store.phone}</Text>
                  </View>
                ) : null}
              </View>
              {store.phone ? (
                <View
                  className="c-press c-btn-outline mt-4 flex h-10 items-center gap-1.5"
                  onClick={() => callStore(store.phone as string)}
                >
                  <GlyphIcon name="phone" className="text-[28rpx]" />
                  <Text>打电话联系门店</Text>
                </View>
              ) : null}
            </View>
          </View>

          {store.announcement ? (
            <View className="mx-4 mt-5 border-y border-[var(--c-border)] py-4">
              <Text className="c-eyebrow block">Announcement</Text>
              <Text className="mt-1.5 block text-[24rpx] font-semibold tracking-[0.04em] text-[var(--c-text)]">
                门店公告
              </Text>
              <Text className="mt-2 block text-[25rpx] leading-[1.85] text-[var(--c-muted)]">
                {store.announcement}
              </Text>
            </View>
          ) : null}

          <View className="mt-5 px-6">
            <Text className="block text-center text-[23rpx] leading-[1.8] tracking-[0.02em] text-[var(--c-muted)]">
              {inSession
                ? "加餐具、催菜等需求请返回菜单后点「服务」联系服务员；直接通话请拨打上方门店电话。"
                : "到店入座后，扫描桌台上的二维码即可点单。本页仅展示门店信息，不支持远程点单或下单。"}
            </Text>
          </View>

          {/* 底部操作条：会话内只提供返回；没有桌台上下文时不能直接进入点单，只能扫码 */}
          <View className="c-bottom-bar c-safe-bottom fixed inset-x-0 bottom-0 z-30 px-4 pt-3">
            {inSession ? (
              <View className="c-press c-btn-primary" onClick={() => void Taro.navigateBack()}>
                <GlyphIcon name="arrow-left" className="text-[32rpx]" />
                <Text>返回菜单</Text>
              </View>
            ) : store.orderingEnabled || store.inquiryEnabled ? (
              <View className="flex items-center gap-2.5">
                {store.inquiryEnabled ? (
                  <View
                    className="c-press c-btn-secondary h-[50px] min-h-[50px] !w-auto shrink-0 px-4"
                    onClick={() =>
                      void Taro.navigateTo({ url: `/modules/store-chat/index?storeId=${store.id}` })
                    }
                  >
                    <GlyphIcon name="chat" className="text-[30rpx]" />
                    <Text>联系门店</Text>
                  </View>
                ) : null}
                {store.orderingEnabled ? (
                  <View className="c-press c-btn-primary min-w-0 flex-1" onClick={handleScan}>
                    <GlyphIcon name="scan" className="text-[32rpx]" />
                    <Text>扫码点单</Text>
                  </View>
                ) : null}
              </View>
            ) : (
              <View
                className="c-btn-primary opacity-45"
                style={{ background: "var(--c-surface-2)", color: "var(--c-muted)" }}
              >
                <Text>本店暂未开放扫码点单</Text>
              </View>
            )}
            <View
              className="c-press mt-2 flex justify-center py-2"
              onClick={() => {
                if (store.phone) callStore(store.phone);
                else toast("该门店暂未提供联系电话");
              }}
            >
              <Text className="text-[23rpx] text-[var(--c-muted)]">打电话联系门店</Text>
            </View>
          </View>
        </>
      )}
    </PageRoot>
  );
}
