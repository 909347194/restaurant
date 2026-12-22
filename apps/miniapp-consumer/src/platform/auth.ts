import Taro from "@tarojs/taro";

import type { AuthProvider } from "@restaurant/shared";

import { AUTH_PROVIDER, PLATFORM_LABEL } from "@/shared/config/env";

export interface AuthLoginPayload {
  /** 服务端登录渠道标识：按当前编译端 TARO_ENV 映射（微信/支付宝/抖音） */
  provider: AuthProvider;
  /** 小程序端静默登录返回的临时凭证（Taro.login 已归一化为 code） */
  code: string;
}

export interface AuthAdapter {
  /** 发起用户授权的静默取码；用户拒绝/环境不支持时应 reject */
  login(): Promise<AuthLoginPayload>;
}

/**
 * 跨端登录适配：Taro.login 在微信/支付宝/抖音端已统一为静默取 code，
 * provider 由编译端映射（weapp→WECHAT、alipay→ALIPAY、tt→DOUYIN），不伪造身份。
 * 后端未配置对应渠道 appid/secret 时会明确返回不支持，壳层直接展示错误。
 */
export const authAdapter: AuthAdapter = {
  async login() {
    const res = await Taro.login();
    if (!res.code) {
      throw new Error(`${PLATFORM_LABEL}登录失败：未获取到登录凭证`);
    }
    return { provider: AUTH_PROVIDER, code: res.code };
  },
};
