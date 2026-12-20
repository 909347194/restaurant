import { createConsumerApi, type HttpAdapter } from "@restaurant/consumer-core";

import { httpAdapter } from "@/platform/request";

/**
 * 顾客端 API 单例：与 H5 共用 consumer-core 的 API 定义，不在这里重复声明接口/路径。
 * 令牌由 httpAdapter.setAuthToken 管理（createConsumerApi 内部按调用传入的 token 设置）。
 */
export const consumerApi = createConsumerApi(httpAdapter);

export type { HttpAdapter };
export { httpAdapter };