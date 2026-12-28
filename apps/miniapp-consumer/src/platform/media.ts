import Taro from "@tarojs/taro";

import {
  ConsumerApiError,
  consumerErrorMessage,
  type GuestChatMediaAdapter,
} from "@restaurant/consumer-core";
import { GUEST_CHAT_API_PATHS, STORE_INQUIRY_API_PATHS, SUCCESS_CODE } from "@restaurant/shared/constants";
import type { ApiResponse, GuestChatMediaUploadResult } from "@restaurant/shared";

import { API_BASE_URL } from "@/shared/config/env";

/**
 * 小程序顾客聊天图片适配器：
 * - 上传：Taro.uploadFile（multipart 字段名 `file`，带游客令牌），响应体是字符串信封，需手动 JSON.parse；
 * - 读取：Taro.downloadFile 带 Authorization 拿到 tempFilePath（`<Image>` 不能带请求头）；
 * - release：tempFilePath 由小程序管理，无需释放。
 * 调用方（聊天页）传入的 file 是 `{ path: 本地临时路径 }`（压缩后的图片）。
 */
export interface MiniProgramChatImageFile {
  path: string;
}

function joinUrl(path: string): string {
  const base = API_BASE_URL.replace(/\/+$/, "");
  if (!base) return path;
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function mediaUrl(mediaPath: string, mediaId?: string): string {
  const base = `${joinUrl(`/api/v1${mediaPath}`)}`;
  return mediaId ? `${base}/${encodeURIComponent(mediaId)}` : base;
}

function asImagePath(file: unknown): string {
  const path = (file as MiniProgramChatImageFile | null | undefined)?.path;
  if (typeof path !== "string" || path.length === 0) {
    throw new ConsumerApiError("图片无效，请重新选择", 40003, 400);
  }
  return path;
}

export function createMiniProgramChatMediaAdapter(options?: { mediaPath?: string }): GuestChatMediaAdapter {
  const mediaPath = options?.mediaPath ?? GUEST_CHAT_API_PATHS.media;
  return {
  async upload(token, file) {
    const filePath = asImagePath(file);
    let res: Taro.uploadFile.SuccessCallbackResult;
    try {
      res = await Taro.uploadFile({
        url: mediaUrl(mediaPath),
        filePath,
        name: "file",
        header: { Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new ConsumerApiError("网络异常，请检查网络后重试", 50000, 0);
    }
    const status = res.statusCode;
    let payload: Partial<ApiResponse<GuestChatMediaUploadResult>> | null;
    try {
      payload = JSON.parse(res.data) as Partial<ApiResponse<GuestChatMediaUploadResult>>;
    } catch {
      payload = null;
    }
    const code = typeof payload?.code === "number" ? payload.code : 50000;
    if (status === 401) {
      throw new ConsumerApiError("页面已过期，请重新扫码", code > 0 ? code : 40100, 401);
    }
    if (status < 200 || status >= 300 || code !== SUCCESS_CODE || !payload?.data) {
      throw new ConsumerApiError(
        consumerErrorMessage(code, payload?.message),
        code,
        status || 500,
      );
    }
    return payload.data;
  },

  resolve(token, mediaId) {
    return new Promise<string>((resolve, reject) => {
      void Taro.downloadFile({
        url: mediaUrl(mediaPath, mediaId),
        header: { Authorization: `Bearer ${token}` },
        success(res) {
          if (res.statusCode === 200 && res.tempFilePath) {
            resolve(res.tempFilePath);
            return;
          }
          reject(
            new ConsumerApiError(
              res.statusCode === 404 ? "图片不存在或已过期" : "图片加载失败，请稍后重试",
              50000,
              res.statusCode || 500,
            ),
          );
        },
        fail() {
          reject(new ConsumerApiError("图片加载失败，请检查网络", 50000, 0));
        },
      });
    });
  },
};
}

export const guestChatMediaAdapter = createMiniProgramChatMediaAdapter();
export const storeInquiryMediaAdapter = createMiniProgramChatMediaAdapter({
  mediaPath: STORE_INQUIRY_API_PATHS.media,
});
