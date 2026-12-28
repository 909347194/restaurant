import { memo } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { Image } from "expo-image";

import { Text } from "@/components/ui/text";
import { env } from "@/src/core/config/env";
import { peekAccessToken } from "@/src/core/auth/token-store";
import { cn } from "@/lib/utils";
import { computeChatImageDisplaySize } from "@/src/modules/chat/lib/chat-media";
import { formatChatTime } from "@/src/modules/chat/lib/format";
import {
  guestChatMessagePreview,
  guestChatSenderName,
  type GuestChatFeedMessage,
} from "../lib/format";
import { resolveGuestChatMediaSource } from "../lib/media";
import { cachedImageSource } from "@/src/modules/chat/lib/image-cache";
import type { GuestChatChannel, GuestChatReplyPreview } from "../types";

function quoteSenderName(reply: GuestChatReplyPreview, channel: GuestChatChannel): string {
  if (reply.senderType === "GUEST") return channel === "INQUIRY" ? "顾客" : "本桌顾客";
  if (reply.senderType === "SYSTEM") return "系统";
  return reply.senderName?.trim() || "同事";
}

function QuoteBlock({
  replyTo,
  align,
  channel,
}: {
  replyTo: GuestChatReplyPreview;
  align: "left" | "right";
  channel: GuestChatChannel;
}) {
  const quoteMedia = replyTo.media;
  const quoteImageSource = quoteMedia
    ? resolveGuestChatMediaSource(quoteMedia, env.apiBaseUrl, peekAccessToken(), "thumb", channel)
    : null;
  const text = replyTo.kind === "IMAGE" ? "[图片]" : replyTo.content?.trim() || "";
  return (
    <View
      className={cn(
        "mb-1 max-w-full flex-row items-center gap-1.5 rounded-xl border-l-2 px-2.5 py-1.5",
        align === "left"
          ? "border-primary/45 bg-muted/85 self-start"
          : "border-primary/60 bg-primary/5 self-end",
      )}
    >
      {quoteImageSource && replyTo.kind === "IMAGE" ? (
        <Image
          source={cachedImageSource(quoteImageSource)}
          style={{ width: 28, height: 28, borderRadius: 6, backgroundColor: "#E5E7EB" }}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : null}
      <Text
        className="text-muted-foreground max-w-[210px] text-[11px] leading-4"
        numberOfLines={1}
      >
        {quoteSenderName(replyTo, channel)}：{text || "[图片]"}
      </Text>
    </View>
  );
}

export interface GuestChatBubbleProps {
  message: GuestChatFeedMessage;
  /** 员工消息缺少 senderStoreName 快照（旧消息/本地乐观消息）时的门店名兜底 */
  fallbackStoreName?: string | null;
  showTime: boolean;
  onPressImage?: () => void;
  onLongPress?: () => void;
  onRetry?: () => void;
  /** 重试失败气泡时禁用重复点击 */
  retrying?: boolean;
  channel?: GuestChatChannel;
}

export const GuestChatBubble = memo(function GuestChatBubble({
  message,
  fallbackStoreName = null,
  showTime,
  onPressImage,
  onLongPress,
  onRetry,
  retrying = false,
  channel = "TABLE",
}: GuestChatBubbleProps) {
  if (message.senderType === "SYSTEM") {
    return (
      <View>
        {showTime ? <TimeDivider iso={message.createdAt} /> : null}
        <View className="my-2 items-center">
          <View className="bg-muted/80 max-w-[86%] rounded-full px-3 py-1">
            <Text className="text-muted-foreground text-center text-[11px] leading-4">
              {message.content?.trim() || "系统提示"}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const isStaff = message.senderType === "STAFF";
  // 统一展示员工所属门店名，不显示内部职务（副厨师长/员工等）
  const storeLabel = isStaff
    ? (message.senderStoreName?.trim() || fallbackStoreName?.trim() || null)
    : null;
  const senderLabel = guestChatSenderName(message, channel);
  const pending = Boolean(message.localStatus);
  const failed = message.localStatus === "failed";

  const localImageUri = message.localImageUri;
  const imageSource = localImageUri
    ? { uri: localImageUri }
    : resolveGuestChatMediaSource(message.media, env.apiBaseUrl, peekAccessToken(), "thumb", channel);
  const imageSize = computeChatImageDisplaySize(message.media?.width, message.media?.height);
  const isImage = message.kind === "IMAGE";
  const text = message.content?.trim() ?? "";

  return (
    <View>
      {showTime ? <TimeDivider iso={message.createdAt} /> : null}

      <View className={cn("mb-3 flex-col", isStaff ? "items-end" : "items-start")}>
        <View className={cn("mb-1 flex-row items-center gap-1.5 px-1", isStaff && "justify-end")}>
          <Text className="text-foreground/75 text-[12px] font-medium" numberOfLines={1}>
            {senderLabel}
          </Text>
          {storeLabel ? (
            <View className="border-primary/25 bg-primary/5 rounded-full border px-2 py-[1px]">
              <Text className="text-primary text-[10px] font-medium leading-[15px]">
                {storeLabel}
              </Text>
            </View>
          ) : null}
        </View>

        <View className={cn("max-w-[84%]", isStaff ? "items-end" : "items-start")}>
          {message.replyTo ? (
            <QuoteBlock replyTo={message.replyTo} align={isStaff ? "right" : "left"} channel={channel} />
          ) : null}

          {isImage ? (
            <Pressable
              accessibilityRole="imagebutton"
              accessibilityLabel="顾客聊天图片，点按查看大图，长按更多操作"
              onPress={pending ? undefined : onPressImage}
              onLongPress={pending ? undefined : onLongPress}
              delayLongPress={320}
              disabled={!imageSource}
              className={cn(
                "overflow-hidden rounded-2xl active:opacity-90",
                isStaff ? "rounded-br-md" : "rounded-bl-md",
                pending && "opacity-65",
              )}
            >
              {imageSource ? (
                <Image
                  source={cachedImageSource(imageSource)}
                  style={{
                    width: imageSize.width,
                    height: imageSize.height,
                    borderRadius: 16,
                    backgroundColor: "#E5E7EB",
                  }}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                  transition={120}
                />
              ) : (
                <View
                  style={{ width: imageSize.width, height: imageSize.height }}
                  className="bg-muted items-center justify-center rounded-2xl"
                >
                  <Text className="text-muted-foreground text-[12px]">图片加载失败</Text>
                </View>
              )}
              {message.localStatus === "uploading" ? (
                <View className="absolute inset-0 items-center justify-center bg-black/25">
                  <ActivityIndicator color="#FFFFFF" size="small" />
                  <Text className="mt-1 text-[11px] font-medium text-white">上传中…</Text>
                </View>
              ) : null}
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="text"
              accessibilityLabel={`${isStaff ? "回复" : "顾客"}：${message.content ?? ""}`}
              onLongPress={pending ? undefined : onLongPress}
              delayLongPress={320}
              className={cn(
                "rounded-2xl px-4 py-2.5 active:opacity-90",
                isStaff
                  ? "bg-primary rounded-br-md"
                  : "border-border/70 bg-card rounded-bl-md border",
                pending && "opacity-70",
              )}
            >
              <Text
                className={cn(
                  "text-[15px] leading-[22px]",
                  isStaff ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {text || (isImage ? "[图片]" : "")}
              </Text>
            </Pressable>
          )}

          {message.localStatus === "uploading" || message.localStatus === "sending" ? (
            <Text className="text-muted-foreground mt-1 px-1 text-[10px]">
              {message.localStatus === "uploading" ? "上传中…" : "发送中…"}
            </Text>
          ) : null}

          {failed ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送失败，点击重试"
              disabled={retrying || !onRetry}
              onPress={onRetry}
              className="mt-1 flex-row items-center gap-1 px-1 py-0.5 active:opacity-70"
            >
              <Text className="text-destructive text-[11px] font-medium">
                {retrying ? "正在重试…" : "发送失败 · 点击重试"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

function TimeDivider({ iso }: { iso: string }) {
  return (
    <View className="my-3 items-center">
      <View className="bg-muted/80 rounded-full px-3 py-1">
        <Text className="text-muted-foreground text-[11px]">{formatChatTime(iso)}</Text>
      </View>
    </View>
  );
}

export function quoteLineForMessage(message: GuestChatFeedMessage): string {
  return `${guestChatSenderName(message)}：${guestChatMessagePreview(message)}`;
}

export function prefixedPreviewForThread(
  senderType: "GUEST" | "STAFF" | "SYSTEM",
  preview: string,
): string {
  const text = preview.trim() || "[图片]";
  if (senderType === "GUEST") return `顾客：${text}`;
  if (senderType === "STAFF") return `已回复：${text}`;
  return text;
}
