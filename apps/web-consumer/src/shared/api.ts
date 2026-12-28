import { createConsumerApi, trackConsumerEvent } from '@restaurant/consumer-core'
import { httpAdapter } from '@/shared/adapters/http'
import { createH5GuestChatMediaAdapter } from '@/modules/chat/media'

// 注入 H5 聊天图片适配器（压缩上传 / 带令牌读 blob），consumer-core 据此 supportsGuestChatMedia=true
export const consumerApi = createConsumerApi(httpAdapter, {
  media: createH5GuestChatMediaAdapter(),
  inquiryMedia: createH5GuestChatMediaAdapter({ mediaPath: '/api/v1/consumer/store-chat/media' }),
})
export { httpAdapter }

/** 顾客端最小埋点：fire-and-forget，失败不影响页面流程 */
export function track(
  name: string,
  props: Record<string, unknown> = {},
  token?: string | null,
): void {
  void trackConsumerEvent(consumerApi, name, props, { token, platform: 'H5' })
}
