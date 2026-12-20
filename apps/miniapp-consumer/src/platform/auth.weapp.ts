import Taro from "@tarojs/taro";

import type { AuthAdapter } from "./auth";

/** 微信小程序：wx.login 静默取 code（不需要 scope 授权弹窗） */
export const authAdapter: AuthAdapter = {
  async login() {
    const res = await Taro.login();
    if (!res.code) {
      throw new Error("微信登录失败：未获取到登录凭证");
    }
    return { provider: "WECHAT", code: res.code };
  },
};