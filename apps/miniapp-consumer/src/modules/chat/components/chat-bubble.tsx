import { useEffect, useState } from "react";

import { Image, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";

import { guestChatDeliveryHint, type GuestChatBubble } from "@restaurant/consumer-core";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { useGuestChatStore } from "@/shared/stores/guest-chat";

import { chatAnchorId, replyQuoteOf } from "../utils";

export interface ChatBubbleProps {
  bubble: GuestChatBubble;
  sessionId: string;
  /** 会话门店名：员工消息缺少 senderStoreName 快照（旧消息）时的兜底 */
  storeName?: string;
  closed?: boolean;
  onRetry: (clientMsgId: string) => void;
}

/** 解析图片可展示的 tempFilePath（带令牌下载，缓存里命中直接返回） */
function useMediaSrc(
  sessionId: string,
  mediaId: string | null,
  localPreview?: string | null,
): {
  src: string | null;
  failed: boolean;
} {
  const [src, setSrc] = useState<string | null>(localPreview ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    if (localPreview) {
      setSrc(localPreview);
      return;
    }
    if (!mediaId) {
      setSrc(null);
      return;
    }
    const controller = useGuestChatStore.getState().getController(sessionId);
    if (!controller) return;
    const peeked = controller.peekMedia(mediaId);
    if (peeked) {
      setSrc(peeked);
      return;
    }
    void controller
      .resolveMedia(mediaId)
      .then((next) => {
        if (!cancelled) setSrc(next);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [mediaId, localPreview, sessionId]);

  return { src, failed };
}

export function ChatBubble({
  bubble,
  sessionId,
  storeName = "",
  closed = false,
  onRetry,
}: ChatBubbleProps) {
  const isMine = bubble.senderType === "GUEST";
  const isSystem = bubble.senderType === "SYSTEM";
  // 投递状态提示统一由 consumer-core 给出，与 H5 保持同一套弱网/失败文案
  const deliveryHint = isMine ? guestChatDeliveryHint(bubble, { closed }) : null;

  const mediaId = bubble.kind === "IMAGE" ? (bubble.media?.id ?? null) : null;
  const { src: imageSrc, failed: imageFailed } = useMediaSrc(
    sessionId,
    mediaId,
    bubble.localPreview,
  );
  const quote = replyQuoteOf(bubble.replyTo);
  const { src: quoteThumb } = useMediaSrc(sessionId, quote?.mediaId ?? null);

  if (isSystem) {
    return (
      <View className="my-1 flex justify-center">
        <Text className="max-w-[86%] rounded-full bg-[var(--c-surface-2)] px-3 py-1 text-center text-[22rpx] leading-snug text-[var(--c-muted)]">
          {bubble.content}
        </Text>
      </View>
    );
  }

  const senderName =
    bubble.senderType === "STAFF" ? bubble.senderName || "门店" : bubble.senderName || "我";
  const avatarChar = senderName.trim().slice(0, 1) || "店";
  // 员工气泡角标统一展示所属门店名，不向顾客暴露内部职务（副厨师长/员工等）
  const storeLabel =
    bubble.senderType === "STAFF"
      ? (bubble.senderStoreName ?? "").trim() || storeName.trim()
      : "";

  function previewImage(): void {
    if (!imageSrc) return;
    void Taro.previewImage({ current: imageSrc, urls: [imageSrc] });
  }

  function retry(): void {
    if (bubble.clientMsgId) onRetry(bubble.clientMsgId);
  }

  return (
    <View id={chatAnchorId(bubble.id)} className={`flex w-full gap-2 ${isMine ? "flex-row-reverse" : "flex-row"}`}>
      {!isMine ? (
        <View className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)]">
          <Text className="text-[26rpx] font-semibold text-[var(--c-on-primary)]">{avatarChar}</Text>
        </View>
      ) : null}

      <View className={`flex min-w-0 max-w-[78%] flex-col ${isMine ? "items-end" : "items-start"}`}>
        {!isMine ? (
          <View className="mb-1 flex items-center gap-1.5 px-1">
            <Text className="text-[24rpx] font-medium leading-none text-[var(--c-muted)]">
              {senderName}
            </Text>
            {storeLabel ? (
              <View className="rounded-full bg-[var(--c-primary-weak)] px-2 py-0.5">
                <Text className="text-[20rpx] font-medium leading-none text-[var(--c-primary)]">
                  {storeLabel}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <View className={`flex flex-col gap-1.5 ${isMine ? "items-end" : "items-start"}`}>
          {/* 回复引用块 */}
          {quote ? (
            <View className="max-w-full rounded-[20rpx] bg-[rgba(35,30,24,0.05)] px-2.5 py-1.5">
              <View className="flex items-center gap-1.5">
                {quoteThumb ? (
                  <Image src={quoteThumb} mode="aspectFill" className="h-7 w-7 rounded shrink-0" />
                ) : null}
                <Text className="line-clamp-2 text-[24rpx] leading-snug text-[var(--c-muted)]">
                  {quote.text}
                </Text>
              </View>
            </View>
          ) : null}

          {/* 图片消息 */}
          {bubble.kind === "IMAGE" ? (
            imageSrc ? (
              <Image
                src={imageSrc}
                mode="widthFix"
                className={`c-press block w-[360rpx] rounded-[28rpx] border border-[var(--c-border)] bg-[var(--c-surface-2)] ${
                  isMine ? "rounded-tr-[10rpx]" : "rounded-tl-[10rpx]"
                }`}
                onClick={previewImage}
              />
            ) : (
              <View
                className="flex h-[220rpx] w-[280rpx] items-center justify-center rounded-[28rpx] border border-dashed border-[var(--c-border)] bg-[var(--c-surface-2)]"
              >
                <Text className="text-[24rpx] text-[var(--c-muted)]">
                  {imageFailed
                    ? "图片加载失败"
                    : bubble.uploading
                      ? "上传中…"
                      : bubble.delivery === "QUEUED"
                        ? "等待网络上传"
                        : bubble.delivery === "FAILED"
                          ? "图片未发送"
                          : "图片加载中…"}
                </Text>
              </View>
            )
          ) : (
            <View
              className={`whitespace-pre-wrap break-words rounded-[28rpx] px-3.5 py-2.5 ${
                isMine
                  ? "rounded-tr-[10rpx] bg-[var(--c-primary)]"
                  : "rounded-tl-[10rpx] border border-[var(--c-border)] bg-[var(--c-surface)]"
              }`}
            >
              <Text
                className={`block text-[29rpx] leading-relaxed ${
                  isMine ? "text-[var(--c-on-primary)]" : "text-[var(--c-text)]"
                }`}
              >
                {bubble.content}
              </Text>
            </View>
          )}
        </View>

        {/* 本人气泡投递状态：等待网络 / 发送中 / 失败原因（可重试才可点） */}
        {isMine && deliveryHint ? (
          deliveryHint.canRetry ? (
            <View className="c-press mt-1 flex items-center gap-1 px-1" onClick={retry}>
              <GlyphIcon
                name="refresh"
                className={`text-[22rpx] ${
                  deliveryHint.tone === "danger"
                    ? "text-[var(--c-accent)]"
                    : "text-[var(--c-muted)]"
                }`}
              />
              <Text
                className={`text-[22rpx] ${
                  deliveryHint.tone === "danger"
                    ? "text-[var(--c-accent)]"
                    : "text-[var(--c-muted)]"
                }`}
              >
                {deliveryHint.text}
              </Text>
            </View>
          ) : (
            <View className="mt-1 flex items-center gap-1 px-1">
              <Text
                className={`text-[22rpx] ${
                  deliveryHint.tone === "danger"
                    ? "text-[var(--c-accent)]"
                    : "text-[var(--c-muted)]"
                }`}
              >
                {deliveryHint.text}
              </Text>
            </View>
          )
        ) : null}
      </View>
    </View>
  );
}