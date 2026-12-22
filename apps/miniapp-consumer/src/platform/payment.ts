import {
  ONLINE_PAYMENT_UNAVAILABLE_MESSAGE,
  type OnlinePaymentAdapter,
  type OnlinePaymentRequest,
  type OnlinePaymentResult,
} from "@restaurant/consumer-core";

/**
 * 微信在线支付预留适配器（当前未开通）：
 * 后端统一支付域与微信商户号/证书/回调域名就绪后，在这里实现 Taro.requestPayment，
 * 页面不直接调用 wx.requestPayment，也不自建支付状态；支付结果以订单实时事件/服务端查询为准。
 */
export const onlinePaymentAdapter: OnlinePaymentAdapter = {
  available: false,
  async pay(_request: OnlinePaymentRequest): Promise<OnlinePaymentResult> {
    throw new Error(ONLINE_PAYMENT_UNAVAILABLE_MESSAGE);
  },
};
