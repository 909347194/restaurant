import { manipulateAsync, SaveFormat, type Action } from "expo-image-manipulator";
import { STORE_CHAT_IMAGE_MAX_BASE64 } from "@restaurant/shared";
import { originalMimeFromUri } from "./chat-media";

export interface PreparedChatImage {
  imageBase64: string;
  width: number;
  height: number;
}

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
 * 聊天展示/首屏发送仍走 prepareChatImageForUpload 的压缩图，原图由发送成功后后台补传。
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
 * - 仍超过服务端 Base64 上限时自动二次压到 960px / 0.52；
 * - 仍过大则本地拦截，不把失败请求发到服务端。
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

/**
 * 旧版 Base64 压缩上传（保留给未切换流式二进制接口的调用方/兜底）。
 */
export async function prepareChatImageForUpload(
  uri: string,
  width: number,
  height: number,
): Promise<PreparedChatImage> {
  let result = await manipulateAsync(uri, resizeActions(width, height, 1280), {
    compress: 0.72,
    format: SaveFormat.JPEG,
    base64: true,
  });
  if (!result.base64 || result.base64.length > STORE_CHAT_IMAGE_MAX_BASE64) {
    result = await manipulateAsync(uri, resizeActions(width, height, 960), {
      compress: 0.52,
      format: SaveFormat.JPEG,
      base64: true,
    });
  }
  if (!result.base64) {
    throw new Error("图片处理失败，请重新拍照");
  }
  if (result.base64.length > STORE_CHAT_IMAGE_MAX_BASE64) {
    throw new Error("图片过大，请靠近主体后重拍");
  }
  return {
    imageBase64: result.base64,
    width: result.width,
    height: result.height,
  };
}