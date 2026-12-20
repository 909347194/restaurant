export interface AuthLoginPayload {
  /** 服务端登录渠道标识（与后端/consumer-core 约定对齐后收敛到 shared 常量） */
  provider: "WECHAT";
  /** 小程序 wx.login 返回的临时登录凭证 */
  code: string;
}

export interface AuthAdapter {
  /** 发起用户授权的静默取码；用户拒绝/环境不支持时应 reject */
  login(): Promise<AuthLoginPayload>;
}

/** 非 weapp 端的兜底：不支持的登录方式明确报错，不伪造身份 */
export const authAdapter: AuthAdapter = {
  login() {
    return Promise.reject(new Error("当前端尚未接入微信登录，请在小程序端使用"));
  },
};