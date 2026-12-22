/**
 * 在线支付预留契约（P1 未来项，当前未开通）。
 * 约束：
 * - 不在小程序/H5 自建支付状态机；未来在线支付必须复用共享订单/支付域的订单与收款记录；
 * - 客户端只负责向服务端取统一支付参数并调起平台收银台，支付结果以服务端订单状态（含实时事件）为准；
 * - 在未配置微信商户号/证书/回调域名之前，适配器 available=false，界面不展示不可用的在线支付按钮，
 *   而是展示「请到前台/收银台付款」的先付后做引导。
 */
export const ONLINE_PAYMENT_UNAVAILABLE_MESSAGE =
  "在线支付尚未开通，请到前台/收银台付款";

export const CONSUMER_PAYMENT_PROVIDERS = ["WECHAT"] as const;
export type ConsumerPaymentProvider = (typeof CONSUMER_PAYMENT_PROVIDERS)[number];

export interface OnlinePaymentRequest {
  /** 共享支付域生成的商户/平台支付单号（与订单号/桌会话关联） */
  paymentNo: string;
  orderId: string;
  amount: number;
  provider: ConsumerPaymentProvider;
  /** 服务端统一下发的平台调起参数（小程序 requestPayment / H5 JSAPI 参数） */
  providerPayload: Record<string, unknown>;
}

export interface OnlinePaymentResult {
  paymentNo: string;
  status: "SUCCESS" | "CANCELLED" | "FAILED";
}

export interface OnlinePaymentAdapter {
  /** 当前环境是否具备在线支付能力（需要后端支付通道与商户配置同时就绪） */
  readonly available: boolean;
  pay(request: OnlinePaymentRequest): Promise<OnlinePaymentResult>;
}
