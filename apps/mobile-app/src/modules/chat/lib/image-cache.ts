import { Image as ExpoImage, type ImageSource } from "expo-image";
import { chatImageCacheKey } from "./chat-media";

/**
 * 聊天图片缓存（门店群 + 顾客接待共用）。
 *
 * 为什么不用默认 URI 当缓存键：聊天图片 URL 带短时签名（exp/sig）或每次查询重新签发，
 * 同一个文件每次拉取 URL 不同，按完整 URL 缓存会永远不命中、滚动回看反复下载。
 * 这里统一用「去掉 query/hash 的路径」作为稳定缓存键（文件名是 UUID，内容不可变），
 * 既保留签名 URL 的安全时效，又让本地磁盘缓存跨页面/跨会话命中。
 *
 * 仅用于图片展示；长按保存仍走原下载逻辑，不影响相册保存质量。
 */
export function cachedImageSource(source: {
  uri: string;
  headers?: Record<string, string>;
}): ImageSource {
  return {
    uri: source.uri,
    cacheKey: chatImageCacheKey(source.uri),
    ...(source.headers ? { headers: source.headers } : {}),
  };
}

/** 退出登录时清空磁盘与内存图片缓存，避免共享设备残留上一班人的聊天图片 */
export async function clearChatImageCache(): Promise<void> {
  await Promise.allSettled([ExpoImage.clearMemoryCache(), ExpoImage.clearDiskCache()]);
}
