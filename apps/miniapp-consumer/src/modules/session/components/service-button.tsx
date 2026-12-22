import { Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { guestChatBadgeCount } from "@/shared/stores/guest-chat";

import { useGuestChatController } from "@/modules/session/use-guest-chat";

export interface ServiceButtonProps {
  sessionId: string;
  token: string;
  /** 门店 ID：在线咨询未开启时跳到门店信息页（那里可打电话联系门店） */
  storeId?: string;
  /** 带「服务」文字（菜单页头用）；缺省为纯图标（子页/订单顶栏用） */
  withLabel?: boolean;
  className?: string;
}

/**
 * 「服务」入口：点击直接进入本桌会话（向服务员求助 / 咨询），带未读角标。
 * 不再弹二选一面板、也不单设「叫服务员到桌」按钮；本店未开启在线咨询时跳到门店信息页（那里可打电话联系门店）。
 * 会话已关闭或未拿到令牌时不渲染；父子页根据会话状态决定是否挂载。
 */
export function ServiceButton({
  sessionId,
  token,
  storeId,
  withLabel = false,
  className = "",
}: ServiceButtonProps) {
  const { snapshot } = useGuestChatController(sessionId, token);
  if (!sessionId || !token || snapshot.closed) return null;

  const badge = guestChatBadgeCount(snapshot);
  const badgeText = badge > 99 ? "99+" : String(badge);

  function handleOpen(): void {
    const chatEnabled = snapshot.enabled === true && !snapshot.closed;
    if (chatEnabled) {
      void Taro.navigateTo({ url: "/modules/chat/index" });
      return;
    }
    if (storeId) {
      void Taro.navigateTo({ url: `/modules/store/index?storeId=${storeId}&inSession=1` });
    } else {
      void Taro.showToast({ title: "本店暂未开启在线咨询，请直接联系服务员", icon: "none" });
    }
  }

  return (
    <View
      className={`c-icon-btn c-press c-hit relative ${withLabel ? "h-8 flex items-center gap-1 px-2.5" : "h-8 w-8"} ${className}`.trim()}
      onClick={handleOpen}
    >
      <GlyphIcon name="service" className="text-[28rpx]" />
      {withLabel ? (
        <Text className="whitespace-nowrap text-[23rpx] font-medium text-[var(--c-text)]">服务</Text>
      ) : null}
      {badge > 0 ? (
        <View className="absolute -right-1 -top-1 flex h-5 min-w-[36rpx] items-center justify-center rounded-full bg-[var(--c-accent)] px-1">
          <Text className="text-[20rpx] font-semibold leading-none text-white">{badgeText}</Text>
        </View>
      ) : null}
    </View>
  );
}
