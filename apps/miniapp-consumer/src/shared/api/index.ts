import { createConsumerApi, trackConsumerEvent, type HttpAdapter } from "@restaurant/consumer-core";

import { guestChatMediaAdapter, storeInquiryMediaAdapter } from "@/platform/media";
import { httpAdapter } from "@/platform/request";
import { CLIENT_PLATFORM } from "@/shared/config/env";

/**
 * 顾客端 API 单例：与 H5 共用 consumer-core 的 API 定义，不在这里重复声明接口/路径。
 * 令牌由 httpAdapter.setAuthToken 管理（createConsumerApi 内部按调用传入的 token 设置）。
 */
// 注入小程序聊天图片适配器（uploadFile / downloadFile），consumer-core 据此 supportsGuestChatMedia=true
export const consumerApi = createConsumerApi(httpAdapter, {
  media: guestChatMediaAdapter,
  inquiryMedia: storeInquiryMediaAdapter,
});

/** 顾客端最小埋点：自动带上当前小程序平台，失败静默不影响页面流程 */
export function track(
  name: string,
  props: Record<string, unknown> = {},
  token?: string | null,
): void {
  void trackConsumerEvent(consumerApi, name, props, { token, platform: CLIENT_PLATFORM });
}

export type { HttpAdapter };
export { httpAdapter };
