import type { ConsumerClientPlatform } from "@restaurant/shared";

/** 顾客端 API 基础地址（Taro 仅注入 TARO_APP_ 前缀的环境变量，见 .env.example） */
export const API_BASE_URL: string = process.env.TARO_APP_API_BASE_URL ?? "";

/** 实时通道地址（可选覆盖）；缺省由 API_BASE_URL 推导为 ws(s)://<host>/socket.io/ */
export const SOCKET_URL: string = process.env.TARO_APP_SOCKET_URL ?? "";

/** 当前编译目标端 */
export const TARO_ENV_NAME: string = process.env.TARO_ENV;

export const IS_WECHAT_MINI = TARO_ENV_NAME === "weapp";

/**
 * 当前壳的客户端平台：写进 qr/resolve 的 clientPlatform 与会话令牌 channel，
 * 后续扩展支付宝/抖音端时按 TARO_ENV 映射，不改页面与业务代码。
 */
export const CLIENT_PLATFORM: ConsumerClientPlatform =
  TARO_ENV_NAME === "alipay"
    ? "ALIPAY_MINI"
    : TARO_ENV_NAME === "tt"
      ? "DOUYIN_MINI"
      : TARO_ENV_NAME === "h5"
        ? "H5"
        : "WECHAT_MINI";
