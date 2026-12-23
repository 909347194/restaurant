import { useState } from "react";

import { Text, Textarea, View } from "@tarojs/components";
import Taro from "@tarojs/taro";

import { GUEST_CHAT_CONTENT_MAX, GUEST_CHAT_IMAGE_MAX_BYTES } from "@restaurant/shared/constants";

import { toast } from "@/shared/lib/toast";
import { GlyphIcon } from "@/shared/ui/glyph-icon";
import type { MiniProgramChatImageFile } from "@/platform/media";

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
  onSend: () => void;
  onSendImage: (file: MiniProgramChatImageFile, localPreview: string) => void;
}

const MAX_EDGE = 1600;
const KEEP_ORIGINAL_UNDER_BYTES = 1.5 * 1024 * 1024;

/**
 * 聊天输入区：图片按钮（相册/拍照 → 校验 ≤5MB → 必要时压缩）+ 多行输入（最多 500 字）+ 发送。
 * 键盘弹起沿用小程序默认 adjustPosition 行为（页面整体上移），不自管键盘高度。
 */
export function ChatComposer({
  value,
  onChange,
  placeholder = "输入消息，服务员看到会回复",
  disabled = false,
  maxLength = GUEST_CHAT_CONTENT_MAX,
  onSend,
  onSendImage,
}: ChatComposerProps) {
  const [processingImage, setProcessingImage] = useState(false);
  const trimmed = value.trim();
  const canSend = !disabled && trimmed.length > 0;
  const nearLimit = value.length >= maxLength - 20;

  async function pickImage(): Promise<void> {
    if (disabled || processingImage) return;
    setProcessingImage(true);
    try {
      const res = await Taro.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sourceType: ["album", "camera"],
        sizeType: ["compressed"],
      });
      const file = res.tempFiles?.[0];
      if (!file) return;
      if (file.size && file.size > GUEST_CHAT_IMAGE_MAX_BYTES) {
        toast("图片不能超过 5MB，请换一张小一点的");
        return;
      }
      let path = file.tempFilePath;
      try {
        const info = await Taro.getImageInfo({ src: path });
        const oversized =
          Math.max(info.width, info.height) > MAX_EDGE ||
          (file.size ?? 0) > KEEP_ORIGINAL_UNDER_BYTES;
        if (oversized) {
          const compressed = await Taro.compressImage({ src: path, quality: 80 });
          if (compressed.tempFilePath) path = compressed.tempFilePath;
        }
      } catch {
        // 尺寸读取/压缩失败时退回原图
      }
      onSendImage({ path }, path);
    } catch (error) {
      const errMsg = (error as { errMsg?: string } | null)?.errMsg ?? "";
      // 用户主动取消选图不提示
      if (!/cancel/i.test(errMsg)) toast("选择图片失败，请重试");
    } finally {
      setProcessingImage(false);
    }
  }

  return (
    <View className="flex items-end gap-2">
      <View
        className={`c-icon-btn c-press c-hit h-10 w-10 shrink-0 ${disabled || processingImage ? "opacity-50" : ""}`}
        onClick={() => void pickImage()}
      >
        <GlyphIcon name="image" className="text-[34rpx]" />
      </View>
      <View className="min-w-0 flex-1 rounded-[36rpx] border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-2">
        <Textarea
          value={value}
          onInput={(event) => onChange(event.detail.value)}
          maxlength={maxLength}
          autoHeight
          disabled={disabled}
          placeholder={placeholder}
          placeholderClass="c-textarea-placeholder"
          className="c-chat-textarea block w-full text-[29rpx] leading-relaxed text-[var(--c-text)]"
        />
        <View className="mt-1 flex items-center justify-between gap-2">
          <Text
            className={`text-[22rpx] leading-none ${
              nearLimit ? "text-[var(--c-accent)]" : "text-[var(--c-muted)]"
            }`}
          >
            {value.length > 0 ? `${value.length}/${maxLength}` : ""}
          </Text>
          <View
            className={`c-press c-btn-primary h-8 min-h-0 rounded-full px-4 ${
              canSend ? "" : "opacity-40"
            }`}
            onClick={() => {
              if (canSend) onSend();
            }}
          >
            <Text className="text-[26rpx] font-semibold">发送</Text>
          </View>
        </View>
      </View>
    </View>
  );
}