import {
  AUTH_PROVIDER_LABELS,
} from "@restaurant/shared/constants";
import type {
  AuthProvider,
  ConsumerClientPlatform,
} from "@restaurant/shared";

/** 顾客端 API 基础地址（Taro 仅注入 TARO_APP_ 前缀的环境变量，见 .env.example） */
export const API_BASE_URL: string = process.env.TARO_APP_API_BASE_URL ?? "";

/** 实时通道地址（可选覆盖）；缺省由 API_BASE_URL 推导为 ws(s)://<host>/socket.io/ */
export const SOCKET_URL: string = process.env.TARO_APP_SOCKET_URL ?? "";

/** 当前编译目标端 */
export const TARO_ENV_NAME: string = process.env.TARO_ENV;

export const IS_WECHAT_MINI = TARO_ENV_NAME === "weapp";

/**
 * 当前壳的客户端平台：写进 qr/resolve 的 clientPlatform 与会话令牌 channel；
 * 后续扩展支付宝/抖音端时按 TARO_ENV 映射，不改页面与业务代码。
 */
function resolveClientPlatform(envName: string): ConsumerClientPlatform {
  if (envName === "weapp") return "WECHAT_MINI";
  if (envName === "alipay") return "ALIPAY_MINI";
  if (envName === "tt") return "DOUYIN_MINI";
  return "H5";
}

export const CLIENT_PLATFORM: ConsumerClientPlatform = resolveClientPlatform(TARO_ENV_NAME);

/** 当前端对应的会员登录渠道（微信/支付宝/抖音） */
export const AUTH_PROVIDER: AuthProvider =
  CLIENT_PLATFORM === "ALIPAY_MINI"
    ? "ALIPAY"
    : CLIENT_PLATFORM === "DOUYIN_MINI"
      ? "DOUYIN"
      : "WECHAT";

export const PLATFORM_LABEL = AUTH_PROVIDER_LABELS[AUTH_PROVIDER];

/** 跨端用户可见的平台文案：页面不写死「微信」，构建到其他端自动切换 */
export const PLATFORM_TEXT = {
  loginAction: `${PLATFORM_LABEL}登录`,
  defaultUserName: `${PLATFORM_LABEL}用户`,
  loginFailFallback: `${PLATFORM_LABEL}登录失败，请重试`,
  historyNeedLogin: `${PLATFORM_LABEL}登录后可查看历史订单`,
  historyListHint: `仅包含当前${PLATFORM_LABEL}账号本人提交的订单`,
  historyGuestMessage: `游客模式下只能查看当前桌台的订单；${PLATFORM_LABEL}登录后可跨桌、跨店查看本人历史订单。`,
  historyBindHint: `登录后在本店下单，订单会自动归属到当前${PLATFORM_LABEL}账号并显示在这里。`,
  profileHistoryHint: `${PLATFORM_LABEL}登录后可查看`,
  orderFooterHint: `无需登录，扫码即可点单 · ${PLATFORM_LABEL}登录后可查看历史订单`,
  scanHint: `使用手机相机或${PLATFORM_LABEL}扫一扫，扫描桌台上的专属二维码即可开始点单。`,
} as const;
