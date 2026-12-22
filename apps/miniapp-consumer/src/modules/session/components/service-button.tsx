import { Text, View } from "@tarojs/components";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { guestChatBadgeCount } from "@/shared/stores/guest-chat";

import { useGuestChatController } from "@/modules/session/use-guest-chat";

export interface ServiceButtonProps {
  sessionId: string;
  token: string;
  /** 点击打开服务面板（ServiceSheet 由页面持有） */
  onClick: () => void;
  /** 带「服务」文字（菜单页头用）；缺省为纯图标（子页/订单顶栏用） */
  withLabel?: boolean;
  className?: string;
}

/**
 * 「服务」入口：图标 + 未读角标（员工在聊天里回复了但顾客还没看）。
 * 会话已关闭或未拿到令牌时不渲染；父子页根据会话状态决定是否挂载。
 */
export function ServiceButton({
  sessionId,
  token,
  onClick,
  withLabel = false,
  className = "",
}: ServiceButtonProps) {
  const { snapshot } = useGuestChatController(sessionId, token);
  if (!sessionId || !token || snapshot.closed) return null;

  const badge = guestChatBadgeCount(snapshot);
  const badgeText = badge > 99 ? "99+" : String(badge);

  return (
    <View
      className={`c-icon-btn c-press c-hit relative ${withLabel ? "h-8 flex items-center gap-1 px-2.5" : "h-8 w-8"} ${className}`.trim()}
      onClick={onClick}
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