import { createConsumerApi, trackConsumerEvent } from '@restaurant/consumer-core'
import { httpAdapter } from '@/shared/adapters/http'

export const consumerApi = createConsumerApi(httpAdapter)
export { httpAdapter }

/** 顾客端最小埋点：fire-and-forget，失败不影响页面流程 */
export function track(
  name: string,
  props: Record<string, unknown> = {},
  token?: string | null,
): void {
  void trackConsumerEvent(consumerApi, name, props, { token, platform: 'H5' })
}
