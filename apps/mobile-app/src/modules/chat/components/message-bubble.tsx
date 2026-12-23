import { memo } from "react";
import { Pressable, View } from "react-native";
import { Image } from "expo-image";
import { Pause, Play } from "lucide-react-native";
import type { StoreChatMessage, StoreChatVoiceMessage } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { env } from "@/src/core/config/env";
import { cn } from "@/lib/utils";
import {
  computeChatImageDisplaySize,
  formatVoiceSeconds,
  resolveChatMediaUrl,
} from "../lib/chat-media";
import { formatChatTime, hqRoleBadge } from "../lib/format";
import { cachedImageSource } from "../lib/image-cache";
import { NameAvatar } from "./name-avatar";

/** 语音条内的装饰波形（固定高度序列；播放态仅整体提亮，避免为纯视觉引入动画开销） */
const VOICE_BARS = [8, 14, 20, 11, 17, 9];

/**
 * 群聊消息气泡（对讲机式轻量展示，不做已读/回复/表情等复杂 IM 能力）：
 * - 文字：别人左侧白底气泡；自己右侧深绿气泡（白字），头像仍在最右，信息层级与微信一致；
 * - 图片：按原图比例缩略展示，长按图片弹出「保存到手机相册」菜单；
 * - 语音：点按气泡播放/停止，带秒数与波形；语音只存在内存，不落库；
 * - 时间分隔只在首条或间隔 > 5 分钟时出现，避免短句刷屏。
 */
export interface ChatMessageBubbleProps {
  message: StoreChatMessage | StoreChatVoiceMessage;
  own: boolean;
  showTime: boolean;
  pending?: boolean;
  /** 语音是否正在播放 */
  playingVoice?: boolean;
  onPressVoice?: () => void;
  /** 点击图片放大预览（全屏查看） */
  onPressImage?: () => void;
  /** 长按图片（由页面弹出保存菜单） */
  onLongPressImage?: () => void;
  /** 发送端原图补传状态（仅自己的图片消息展示）：uploading / failed / ready */
  originalUploadState?: "uploading" | "failed" | "ready" | null;
  /** 点击「原图上传失败·点击重试」 */
  onRetryOriginalUpload?: () => void;
  /** 本地投递状态（发送中 / 失败可重试）；未确认的乐观气泡用 */
  localStatus?: "sending" | "failed" | null;
  /** 发送失败气泡点击重试 */
  onRetrySend?: () => void;
  /** 失败原因（限流/网络等），用于给出可操作提示 */
  localError?: string | null;
}

export const ChatMessageBubble = memo(function ChatMessageBubble({
  message,
  own,
  showTime,
  pending = false,
  playingVoice = false,
  onPressVoice,
  onPressImage,
  onLongPressImage,
  originalUploadState = null,
  onRetryOriginalUpload,
  localStatus = null,
  onRetrySend,
  localError = null,
}: ChatMessageBubbleProps) {
  // 只给总部职能部门挂角标；门店侧职称（店长/厨师长/经理/员工…）不显示
  const roleLabel = own ? null : hqRoleBadge(message.senderRoles);
  const isVoice = "audioBase64" in message;
  const imageUri =
    !isVoice && message.kind === "IMAGE"
      ? resolveChatMediaUrl(message.imageUrl, env.apiBaseUrl)
      : null;
  const imageSize =
    !isVoice && message.kind === "IMAGE"
      ? computeChatImageDisplaySize(message.imageWidth, message.imageHeight)
      : null;
  const showPendingDim = pending && localStatus !== "failed";

  return (
    <View>
      {showTime ? (
        <View className="my-3 items-center">
          <View className="bg-muted/80 rounded-full px-3 py-1">
            <Text className="text-muted-foreground text-[11px]">
              {formatChatTime(message.createdAt)}
            </Text>
          </View>
        </View>
      ) : null}

      <View className={cn("mb-3 flex-row items-start gap-2.5", own && "flex-row-reverse")}>
        <NameAvatar name={message.senderName} size={34} />

        <View className={cn("flex-1", own ? "items-end" : "items-start")}>
          {!own ? (
            <View className="mb-1 flex-row items-center gap-1.5 px-1">
              <Text className="text-foreground/80 text-[12px] font-medium" numberOfLines={1}>
                {message.senderName}
              </Text>
              {roleLabel ? (
                <View className="border-primary/25 bg-primary/5 rounded-[5px] border px-1.5 py-[1px]">
                  <Text className="text-primary text-[10px] font-medium leading-[15px]">
                    {roleLabel}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          {isVoice ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`语音消息 ${formatVoiceSeconds(message.durationMs)}，点击${
                playingVoice ? "停止" : "播放"
              }`}
              onPress={onPressVoice}
              disabled={pending}
              className={cn(
                "max-w-[82%] min-w-[136px] flex-row items-center gap-3 rounded-3xl px-4 py-3 active:opacity-85",
                own ? "bg-primary rounded-br-md" : "border-border/70 bg-card rounded-bl-md border",
                showPendingDim && "opacity-60",
              )}
            >
              <Icon
                as={playingVoice ? Pause : Play}
                size={17}
                className={own ? "text-primary-foreground" : "text-primary"}
              />
              <View className="flex-1 flex-row items-center gap-[3px]">
                {VOICE_BARS.map((height, index) => (
                  <View
                    key={index}
                    style={{ height, opacity: playingVoice ? 0.95 : 0.55 }}
                    className={cn(
                      "w-[3px] rounded-full",
                      own ? "bg-primary-foreground" : "bg-primary",
                    )}
                  />
                ))}
              </View>
              <Text
                className={cn(
                  "text-[12px] font-medium tabular-nums",
                  own ? "text-primary-foreground/90" : "text-muted-foreground",
                )}
              >
                {formatVoiceSeconds(message.durationMs)}
              </Text>
            </Pressable>
          ) : imageUri && imageSize ? (
            <Pressable
              accessibilityRole="imagebutton"
              accessibilityLabel="聊天图片，点击放大，长按保存到手机相册"
              onPress={onPressImage}
              onLongPress={onLongPressImage}
              delayLongPress={320}
              disabled={pending}
              className={cn(
                "max-w-[82%] overflow-hidden rounded-2xl active:opacity-90",
                own ? "rounded-br-md" : "rounded-bl-md",
                showPendingDim && "opacity-60",
              )}
            >
              <Image
                source={cachedImageSource({ uri: imageUri })}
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
            </Pressable>
          ) : (
            <View
              className={cn(
                "max-w-[82%] rounded-3xl px-4 py-2.5",
                own ? "bg-primary rounded-br-md" : "border-border/70 bg-card rounded-bl-md border",
                showPendingDim && "opacity-60",
              )}
            >
              <Text
                className={cn(
                  "text-[15px] leading-[22px]",
                  own ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {message.content}
              </Text>
            </View>
          )}

          {localStatus === "sending" || (pending && localStatus !== "failed") ? (
            <Text className="text-muted-foreground mt-1 px-1 text-[10px]">发送中…</Text>
          ) : localStatus === "failed" ? (
            own ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="发送失败，点击重试"
                disabled={!onRetrySend}
                onPress={onRetrySend}
                hitSlop={8}
                className="mt-1 px-1 py-0.5 active:opacity-70"
              >
                <Text
                  className="text-destructive text-[11px] font-medium"
                  numberOfLines={2}
                >
                  {localError ? `${localError} · 点击重试` : "发送失败 · 点击重试"}
                </Text>
              </Pressable>
            ) : (
              <Text className="text-muted-foreground mt-1 px-1 text-[10px]">发送中…</Text>
            )
          ) : own && originalUploadState ? (
            originalUploadState === "failed" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="原图上传失败，点击重试"
                onPress={onRetryOriginalUpload}
                hitSlop={8}
                className="mt-1 px-1 active:opacity-70"
              >
                <Text className="text-destructive text-[10px] font-medium">
                  原图上传失败 · 点击重试
                </Text>
              </Pressable>
            ) : (
              <Text className="text-muted-foreground mt-1 px-1 text-[10px]">
                {originalUploadState === "uploading" ? "原图上传中…" : "原图已就绪"}
              </Text>
            )
          ) : null}
        </View>
      </View>
    </View>
  );
});
