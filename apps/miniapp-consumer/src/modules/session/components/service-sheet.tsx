import { Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";

import { Sheet } from "@restaurant/ui-react";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import {
  guestChatBadgeCount,
  guestChatLatestReplyText,
} from "@/shared/stores/guest-chat";

import { useGuestChatController } from "@/modules/session/use-guest-chat";
import { useServiceCall } from "@/modules/session/use-service-call";

export interface ServiceSheetProps {
  open: boolean;
  sessionId: string;
  token: string;
  storeName?: string;
  tableName?: string;
  partySize?: number;
  onClose: () => void;
}

/**
 * 服务员面板（与 H5 的 SessionServiceButton 面板一致）：
 * ① 呼叫服务员到桌（30 秒冷却） ② 发消息给门店（门店开启在线沟通时显示，带未读角标与最新回复摘要）。
 */
export function ServiceSheet({
  open,
  sessionId,
  token,
  storeName = "",
  tableName = "",
  partySize,
  onClose,
}: ServiceSheetProps) {
  const { snapshot } = useGuestChatController(sessionId, token);
  const serviceCall = useServiceCall(sessionId, token);

  const state = snapshot.state;
  const store = storeName || state?.storeName || "";
  const table = tableName || state?.tableName || "";
  const size = partySize ?? state?.partySize ?? 0;
  const subtitle = [
    store,
    table ? `${table} 桌` : "",
    size ? `${size} 人` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const chatEnabled = snapshot.enabled === true && !snapshot.closed;
  const badge = guestChatBadgeCount(snapshot);
  const badgeText = badge > 99 ? "99+" : String(badge);
  const latestReply = guestChatLatestReplyText(snapshot);
  const callDisabled = serviceCall.calling || serviceCall.remaining > 0;

  function handleCall(): void {
    if (callDisabled) return;
    void serviceCall.call().then((ok) => {
      if (ok) onClose();
    });
  }

  function goChat(): void {
    onClose();
    void Taro.navigateTo({ url: "/modules/chat/index" });
  }

  return (
    <Sheet open={open} title="需要什么帮助？" onClose={onClose}>
      <View className="px-5 pb-6 pt-3">
        {subtitle ? (
          <Text className="c-serif block text-[26rpx] leading-relaxed text-[var(--c-text)]">
            {subtitle}
          </Text>
        ) : null}
        <Text className="mt-1 block text-[24rpx] leading-relaxed text-[var(--c-muted)]">
          服务只面向本桌与门店，同桌伙伴都能看到门店回复。
        </Text>

        <View className="mt-4 flex flex-col gap-2.5">
          {/* 选项一：叫服务员到桌（站内通知，不是拨打电话） */}
          <View
            className={`c-press flex items-center gap-3 rounded-[28rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-4 py-3.5 ${
              callDisabled ? "opacity-60" : ""
            }`}
            onClick={handleCall}
          >
            <View className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[20rpx] bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
              <GlyphIcon name="bell" className="text-[32rpx]" />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="block text-[28rpx] font-semibold leading-tight text-[var(--c-text)]">
                {serviceCall.calling ? "正在通知服务员…" : "叫服务员到桌"}
              </Text>
              <Text className="mt-1 block text-[24rpx] leading-snug text-[var(--c-muted)]">
                {serviceCall.remaining > 0 ? (
                  `已通知门店，${serviceCall.remaining}s 后可再按`
                ) : (
                  <>
                    门店会收到本桌提醒，服务员过来处理
                    <Text className="whitespace-nowrap">（不是打电话）</Text>
                  </>
                )}
              </Text>
            </View>
            <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
          </View>

          {/* 选项二：给门店留言（异步留言，不是拨打电话） */}
          {chatEnabled ? (
            <View
              className="c-press relative flex items-center gap-3 rounded-[28rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-4 py-3.5"
              onClick={goChat}
            >
              <View className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[20rpx] bg-[var(--c-surface-2)] text-[var(--c-accent)]">
                <GlyphIcon name="chat" className="text-[32rpx]" />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="block text-[28rpx] font-semibold leading-tight text-[var(--c-text)]">
                  给门店留言
                </Text>
                <Text className="mt-1 block truncate text-[24rpx] leading-snug text-[var(--c-muted)]">
                  {latestReply ? `最新回复：${latestReply}` : "发文字或图片，服务员看到后在这里回复"}
                </Text>
              </View>
              {badge > 0 ? (
                <View className="flex h-5 min-w-[40rpx] shrink-0 items-center justify-center rounded-full bg-[var(--c-accent)] px-1.5">
                  <Text className="text-[20rpx] font-semibold leading-none text-white">
                    {badgeText}
                  </Text>
                </View>
              ) : (
                <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
              )}
            </View>
          ) : null}
        </View>

        {/* 防误解说明：两项都在小程序内完成，不会拨打电话 */}
        <Text className="mt-3 block text-[22rpx] leading-relaxed text-[var(--c-muted)]">
          以上都不会拨打门店电话：着急的事用「叫服务员到桌」，其他问题用「给门店留言」。
        </Text>
      </View>
    </Sheet>
  );
}