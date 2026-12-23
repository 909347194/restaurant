import { manipulateAsync, SaveFormat, type Action } from "expo-image-manipulator";
import { originalMimeFromUri } from "./chat-media";

export interface PreparedChatImageFile {
  uri: string;
  width: number;
  height: number;
}

export interface PreparedChatOriginal {
  uri: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
}

/**
 * 准备长按保存用的「原图」：
 * - JPEG/PNG/WebP 直接上传本地原始文件（不缩放、不二次压缩，字节级原图）；
 * - 相机返回 HEIC 等非三格式时只做「原尺寸 JPEG 转码」（不 resize），保证 Android 接收方也能保存。
 * 聊天展示/首屏发送走 prepareChatImageFileForUpload 的压缩图，原图由发送成功后后台补传。
 */
export async function prepareChatImageOriginal(uri: string): Promise<PreparedChatOriginal> {
  const mimeType = originalMimeFromUri(uri);
  if (mimeType) return { uri, mimeType };
  const result = await manipulateAsync(uri, [], { compress: 1, format: SaveFormat.JPEG });
  return { uri: result.uri, mimeType: "image/jpeg" };
}

/** 按最长边限制等比生成 resize action；原图未超限时返回空数组（仅重编码压缩） */
function resizeActions(width: number, height: number, maxDimension: number): Action[] {
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || longest <= maxDimension) return [];
  return [width >= height ? { resize: { width: maxDimension } } : { resize: { height: maxDimension } }];
}

/**
 * 拍照后上传前压缩（参考微信聊天图片：清晰够看、上传快）：
 * - 最长边压到 1280px，JPEG 0.72 质量；
 * - 像素仍偏大时二次压到 960px / 0.52，降低上传体积与接收端解码内存。
 */
export async function prepareChatImageFileForUpload(
  uri: string,
  width: number,
  height: number,
): Promise<PreparedChatImageFile> {
  let result = await manipulateAsync(uri, resizeActions(width, height, 1280), {
    compress: 0.72,
    format: SaveFormat.JPEG,
  });
  if (result.width * result.height > 1_500_000) {
    result = await manipulateAsync(uri, resizeActions(width, height, 960), {
      compress: 0.52,
      format: SaveFormat.JPEG,
    });
  }
  return { uri: result.uri, width: result.width, height: result.height };
}
