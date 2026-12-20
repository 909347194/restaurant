import { Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";

import { useGuestStore } from "@/shared/stores/guest";
import { useMemberStore } from "@/shared/stores/member";
import { PageRoot } from "@/shared/ui/page-root";
import { EmptyView } from "@/shared/ui/states";

/**
 * 我的订单（历史订单）：
 * - 仅微信登录后可见（跨桌、跨店历史）；游客只能查看当前桌会话订单；
 * - 数据接口属于 M3 会员登录的一部分，当前先完成登录闸门与空态，接口接入后在此列表替换。
 */
export default function HistoryPage() {
  const memberSession = useMemberStore((state) => state.session);
  const currentSessionId = useGuestStore((state) => state.currentSessionId);
  const currentCredential = useGuestStore((state) =>
    state.currentSessionId ? state.credentials[state.currentSessionId] : undefined,
  );

  useDidShow(() => {
    useMemberStore.getState().hydrate();
    useGuestStore.getState().hydrateCurrent();
  });

  const hasCurrentSession = Boolean(currentSessionId && currentCredential);

  return (
    <PageRoot theme="CLASSIC" className="pb-10">
      <View className="px-4 pt-5">
        <Text className="block text-[22px] font-bold">我的订单</Text>
        <Text className="mt-1 block text-[13px] text-[var(--c-muted)]">
          按订单轮次倒序展示，仅包含当前微信账号本人提交的订单
        </Text>
      </View>

      {!memberSession ? (
        <View className="px-4 pt-4">
          <EmptyView
            title="登录后查看历史订单"
            message="游客模式下只能查看当前桌台的订单；微信登录后可跨桌、跨店查看本人历史订单。"
            actionLabel="去登录"
            onAction={() => void Taro.switchTab({ url: "/modules/profile/index" })}
            secondaryLabel={hasCurrentSession ? "查看当前桌订单" : "先去扫码点单"}
            onSecondary={() => {
              if (hasCurrentSession) {
                void Taro.navigateTo({
                  url: `/modules/orders/index?sessionId=${currentSessionId}`,
                });
              } else {
                void Taro.navigateTo({ url: "/modules/scan/index" });
              }
            }}
          />
        </View>
      ) : (
        <View className="px-4 pt-4">
          <EmptyView
            title="暂无历史订单"
            message="完成微信登录并在门店下单后，历史订单会显示在这里；当前版本的历史订单同步将在微信登录上线后开放。"
            actionLabel={hasCurrentSession ? "查看当前桌订单" : "去扫码点单"}
            onAction={() => {
              if (hasCurrentSession) {
                void Taro.navigateTo({
                  url: `/modules/orders/index?sessionId=${currentSessionId}`,
                });
              } else {
                void Taro.navigateTo({ url: "/modules/scan/index" });
              }
            }}
          />
        </View>
      )}
    </PageRoot>
  );
}