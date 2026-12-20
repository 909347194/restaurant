import { useEffect } from "react";

import { Image, Text, View } from "@tarojs/components";
import Taro, { useRouter } from "@tarojs/taro";
import { useQuery } from "@tanstack/react-query";
import { readableOn, themeColor } from "@restaurant/consumer-core";
import { CONSUMER_TEMPLATE_LABELS, CONSUMER_THEME_PRESET_LABELS } from "@restaurant/shared";

import { themeAdapter } from "@/platform/theme";

import { consumerApi } from "@/shared/api";
import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";
import { ErrorView, LoadingView } from "@/shared/ui/states";

export default function StorePreviewPage() {
  const { params } = useRouter();
  const storeId = params.storeId ?? "";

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
      backgroundColor: "#f7f4f0",
    });
  }, [store]);

  function handleScan(): void {
    void Taro.navigateTo({ url: "/modules/scan/index" });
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
    <PageRoot theme={store ?? "CLASSIC"} className="pb-28">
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
            <View
              className="relative min-h-[188px] overflow-hidden rounded-[28px] p-6"
              style={{ background: "linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))" }}
            >
              {store.coverUrl ? (
                <Image
                  src={store.coverUrl}
                  mode="aspectFill"
                  className="absolute inset-0 h-full w-full"
                />
              ) : null}
              {store.coverUrl ? <View className="absolute inset-0 bg-white/55" /> : null}
              <View className="relative flex items-center gap-4">
                {store.logoUrl ? (
                  <Image
                    src={store.logoUrl}
                    mode="aspectFill"
                    className="h-16 w-16 shrink-0 rounded-[22px] bg-[var(--c-surface)] shadow-lg"
                  />
                ) : (
                  <View className="flex h-16 w-16 shrink-0 items-center justify-center rounded-[22px] bg-[var(--c-primary)] text-[26px] font-bold text-[var(--c-on-primary)] shadow-lg">
                    <Text>{store.name.slice(0, 1)}</Text>
                  </View>
                )}
                <View className="min-w-0">
                  <Text className="block text-[22px] font-bold leading-snug">{store.name}</Text>
                  {store.heroTitle ? (
                    <Text className="mt-1 block text-[13px] font-medium opacity-80">
                      {store.heroTitle}
                    </Text>
                  ) : null}
                  <View className="mt-2 flex flex-wrap gap-1.5">
                    <Text className="rounded-full bg-white/70 px-2.5 py-0.5 text-[11px] font-medium">
                      {CONSUMER_THEME_PRESET_LABELS[store.themePreset]}风格
                    </Text>
                    <Text className="rounded-full bg-white/70 px-2.5 py-0.5 text-[11px] font-medium">
                      {CONSUMER_TEMPLATE_LABELS[store.templateKey]}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          </View>

          {!store.orderingEnabled ? (
            <View className="mt-4 px-4">
              <View className="flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-3 text-[12.5px] leading-relaxed text-amber-800">
                <Text>!</Text>
                <Text className="flex-1">
                  本店暂未开放扫码点单，请直接联系门店服务员点餐；如需了解营业信息可先致电门店。
                </Text>
              </View>
            </View>
          ) : null}

          <View className="mt-4 px-4">
            <View className="c-card p-4">
              <Text className="block text-[14px] font-semibold">门店信息</Text>
              <View className="mt-3 flex flex-col gap-2.5 text-[13px]">
                <View className="flex gap-2">
                  <Text className="w-14 shrink-0 text-[var(--c-muted)]">地址</Text>
                  <Text className="flex-1">{store.address || "地址待完善"}</Text>
                </View>
                {store.businessHours ? (
                  <View className="flex gap-2">
                    <Text className="w-14 shrink-0 text-[var(--c-muted)]">营业时间</Text>
                    <Text className="flex-1">{store.businessHours}</Text>
                  </View>
                ) : null}
                {store.phone ? (
                  <View className="flex gap-2">
                    <Text className="w-14 shrink-0 text-[var(--c-muted)]">电话</Text>
                    <Text className="flex-1">{store.phone}</Text>
                  </View>
                ) : null}
              </View>
              {store.phone ? (
                <View
                  className="c-press mt-4 flex items-center justify-center rounded-full bg-[var(--c-surface-2)] py-2.5"
                  onClick={() => void Taro.makePhoneCall({ phoneNumber: store.phone as string })}
                >
                  <Text className="text-[13px] font-semibold text-[var(--c-text)]">致电门店</Text>
                </View>
              ) : null}
            </View>
          </View>

          {store.announcement ? (
            <View className="mt-4 px-4">
              <View className="rounded-2xl bg-[var(--c-primary-weak)] px-4 py-3">
                <Text className="block text-[12px] font-semibold text-[var(--c-primary)]">
                  门店公告
                </Text>
                <Text className="mt-1 block text-[13px] leading-relaxed text-[var(--c-text)]">
                  {store.announcement}
                </Text>
              </View>
            </View>
          ) : null}

          <View className="mt-5 px-4">
            <View className="rounded-2xl border border-dashed border-[var(--c-border)] px-4 py-4">
              <Text className="block text-center text-[13px] leading-relaxed text-[var(--c-muted)]">
                到店入座后，扫描桌台上的二维码即可点单。本页仅展示门店信息，不支持远程点单或下单。
              </Text>
            </View>
          </View>

          {/* 底部操作条：没有桌台上下文时不能直接进入点单，只能扫码 */}
          <View className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--c-border)] bg-[var(--c-surface)]/95 px-4 pb-5 pt-3 backdrop-blur">
            {store.orderingEnabled ? (
              <View
                className="c-press flex items-center justify-center rounded-full bg-[var(--c-primary)] py-3"
                onClick={handleScan}
              >
                <Text className="text-[15px] font-semibold text-[var(--c-on-primary)]">
                  扫码点单 · 扫描桌台二维码
                </Text>
              </View>
            ) : (
              <View className="flex items-center justify-center rounded-full bg-[var(--c-surface-2)] py-3">
                <Text className="text-[14px] font-semibold text-[var(--c-muted)]">
                  本店暂未开放扫码点单
                </Text>
              </View>
            )}
            <View
              className="c-press mt-2 flex items-center justify-center py-1"
              onClick={() => {
                if (store.phone) void Taro.makePhoneCall({ phoneNumber: store.phone });
                else toast("该门店暂未提供联系电话");
              }}
            >
              <Text className="text-[12px] text-[var(--c-muted)]">联系门店 · 到店咨询</Text>
            </View>
          </View>
        </>
      )}
    </PageRoot>
  );
}