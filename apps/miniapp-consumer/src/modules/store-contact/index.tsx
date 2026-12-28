import { useMemo, useState } from "react";

import { Image, Input, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { useQuery } from "@tanstack/react-query";
import { themeColor } from "@restaurant/consumer-core";

import { consumerApi } from "@/shared/api";
import { PageRoot } from "@/shared/ui/page-root";
import { EmptyView, ErrorView, LoadingView } from "@/shared/ui/states";
import { GlyphIcon } from "@/shared/ui/glyph-icon";

/** 联系门店：只列出已开启门店咨询的门店，选定后进入独立咨询线程 */
export default function StoreContactPickerPage() {
  const [keyword, setKeyword] = useState("");
  const storesQuery = useQuery({
    queryKey: ["consumer-stores"],
    queryFn: () => consumerApi.listStores(),
    staleTime: 60_000,
  });
  const stores = useMemo(
    () => (storesQuery.data ?? []).filter((store) => store.inquiryEnabled),
    [storesQuery.data],
  );
  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return stores;
    return stores.filter((store) =>
      [store.name, store.address ?? ""].some((text) => text.toLowerCase().includes(q)),
    );
  }, [keyword, stores]);

  return (
    <PageRoot theme="CLASSIC" className="pb-10">
      <View className="px-4 pt-4">
        <View className="c-hero relative overflow-hidden px-5 py-6">
          <Text className="c-hero-watermark">问</Text>
          <View className="relative">
            <Text className="c-eyebrow">Reservation &amp; Inquiry</Text>
            <Text className="c-serif mt-2 block text-[44rpx] leading-snug text-[var(--c-on-primary)]">
              联系门店
            </Text>
            <Text className="mt-2 block max-w-[540rpx] text-[25rpx] leading-relaxed text-[var(--c-on-primary)] opacity-75">
              订座 · 包间 · 菜单咨询。选择门店在线留言，具体预订结果以门店回复为准。
            </Text>
          </View>
        </View>

        <View className="mt-4 flex items-center gap-2.5 rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-3.5 py-2.5">
          <GlyphIcon name="search" className="shrink-0 text-[30rpx] text-[var(--c-muted)]" />
          <Input
            value={keyword}
            onInput={(event) => setKeyword(event.detail.value)}
            placeholder="搜索门店名称或地址"
            placeholderClass="c-input-placeholder"
            className="h-auto min-w-0 flex-1 border-0 bg-transparent px-0 text-[28rpx] text-foreground"
          />
        </View>

        <View className="mt-4">
          {storesQuery.isPending ? (
            <LoadingView text="正在加载可咨询门店…" />
          ) : storesQuery.isError ? (
            <ErrorView title="门店列表加载失败" message="请检查网络后重试" actionLabel="重新加载" onAction={() => void storesQuery.refetch()} />
          ) : filtered.length === 0 ? (
            <EmptyView
              title={keyword ? "没有匹配的门店" : "暂无可在线咨询的门店"}
              message={keyword ? "换个关键词试试" : "门店开启“联系门店”后会显示在这里，也可以直接致电门店咨询。"}
            />
          ) : (
            <View className="flex flex-col gap-3">
              {filtered.map((store) => {
                const color = store.accentColor ?? themeColor(store.themePreset);
                return (
                  <View
                    key={store.id}
                    className="c-card c-press flex items-center gap-4 px-4 py-4"
                    onClick={() =>
                      void Taro.navigateTo({ url: `/modules/store-chat/index?storeId=${store.id}` })
                    }
                  >
                    {store.logoUrl ? (
                      <Image src={store.logoUrl} mode="aspectFill" className="h-14 w-14 shrink-0 rounded-[20rpx] border border-[var(--c-border)]" />
                    ) : (
                      <View className="c-seal-box h-14 w-14 shrink-0 rounded-[20rpx] text-[40rpx]" style={{ color }}>
                        <Text>{store.name.slice(0, 1)}</Text>
                      </View>
                    )}
                    <View className="min-w-0 flex-1">
                      <Text className="c-serif block truncate text-[33rpx] font-semibold">{store.name}</Text>
                      <Text className="mt-1 block truncate text-[23rpx] text-[var(--c-muted)]">
                        {store.address || store.businessHours || "点击联系门店"}
                      </Text>
                      <Text className="mt-2 inline-block rounded-full bg-[var(--c-primary-weak)] px-2 py-0.5 text-[21rpx] text-[var(--c-primary)]">
                        联系门店
                      </Text>
                    </View>
                    <GlyphIcon name="chevron-right" className="shrink-0 text-[26rpx] text-[var(--c-muted)]" />
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </View>
    </PageRoot>
  );
}
