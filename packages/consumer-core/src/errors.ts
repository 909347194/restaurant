import {
  ERROR_CODES,
} from "@restaurant/shared/constants";

/** 类型化业务错误：code 为后端业务码（0 表示成功），status 为 HTTP 状态码 */
export class ConsumerApiError extends Error {
  readonly code: number;
  readonly status: number;
  constructor(message: string, code: number = ERROR_CODES.INTERNAL_ERROR, status = 500) {
    super(message);
    this.name = "ConsumerApiError";
    this.code = code;
    this.status = status;
  }
}

const MESSAGES: Record<number, string> = {
  [ERROR_CODES.UNAUTHORIZED]: "页面已过期，请重新扫码",
  [ERROR_CODES.FORBIDDEN]: "无法进入该桌台，请重新扫码或联系服务员",
  [ERROR_CODES.NOT_FOUND]: "桌台或会话不存在，请重新扫码",
  [ERROR_CODES.VALIDATION_FAILED]: "提交内容有误，请检查后重试",
  [ERROR_CODES.CONSUMER_ORDERING_DISABLED]: "本店暂未开放扫码点单，请联系服务员",
  [ERROR_CODES.CONSUMER_ORDERING_PAUSED]: "本店暂时停止接单，请稍后再试",
  [ERROR_CODES.SELF_OPEN_DISABLED]: "请告知服务员开台后再扫码点单",
  [ERROR_CODES.TABLE_PENDING_CLEAN]: "该桌正在结账清台，请稍候或联系服务员",
  [ERROR_CODES.SESSION_NOT_OPEN]: "本次用餐已结账或结束，暂不能继续点单",
  [ERROR_CODES.CART_EMPTY]: "购物车是空的，请先选择菜品",
  [ERROR_CODES.CART_ITEM_UNAVAILABLE]: "购物车中有已售罄或不可点的菜品，请调整后再提交",
  [ERROR_CODES.ORDER_ALREADY_PAID]: "订单已收款，无需重复支付",
  [ERROR_CODES.GUEST_CHAT_SESSION_CLOSED]: "本次用餐已结束，消息未能发送",
  [ERROR_CODES.GUEST_CHAT_MEDIA_INVALID]: "图片格式或大小不符合要求，请重新选择",
  [ERROR_CODES.GUEST_CHAT_INVALID_REPLY]: "引用的消息不存在或已失效",
};

/** 业务码 → 顾客可读文案；后端 message 更具体时优先用后端 message */
export function consumerErrorMessage(
  code: number | undefined,
  serverMessage?: string | null,
): string {
  if (serverMessage && serverMessage.trim()) return serverMessage.trim();
  if (code !== undefined && MESSAGES[code]) return MESSAGES[code]!;
  return "网络异常，请稍后重试";
}

export function isUnauthorized(err: unknown): boolean {
  return err instanceof ConsumerApiError && (err.status === 401 || err.code === ERROR_CODES.UNAUTHORIZED);
}
