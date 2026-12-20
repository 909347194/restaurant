/**
 * 微信小程序登录 provider：jscode2session（只换取 openid/unionid，不请求头像昵称手机号）。
 * - 未配置 WECHAT_MINI_APPID / WECHAT_MINI_SECRET 时明确返回未开放，不阻断游客点单；
 * - openid / session_key 不写日志、不返回客户端；
 * - 仅测试环境可通过 setWechatExchangeForTest 注入 mock，替代真实微信网络调用。
 */
import { ERROR_CODES } from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { env } from "../../core/config/env.js";

export interface WechatSessionResult {
  openId: string;
  unionId: string | null;
}

type WechatExchanger = (code: string) => Promise<WechatSessionResult>;

let testExchanger: WechatExchanger | null = null;

/** 测试钩子：注入/清除 mock 的 code2session；非测试环境调用无效 */
export function setWechatExchangeForTest(exchanger: WechatExchanger | null): void {
  if (env.NODE_ENV !== "test") return;
  testExchanger = exchanger;
}

export function wechatMiniAppId(): string {
  return env.WECHAT_MINI_APPID?.trim() || "dev-wechat-mini";
}

export async function exchangeWechatCode(code: string): Promise<WechatSessionResult> {
  if (testExchanger) return testExchanger(code);

  const appid = env.WECHAT_MINI_APPID?.trim();
  const secret = env.WECHAT_MINI_SECRET?.trim();
  if (!appid || !secret) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "微信登录暂未开放，请使用游客模式点单",
      400,
    );
  }

  const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
  url.searchParams.set("appid", appid);
  url.searchParams.set("secret", secret);
  url.searchParams.set("js_code", code);
  url.searchParams.set("grant_type", "authorization_code");

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new BusinessError(ERROR_CODES.INTERNAL_ERROR, "微信登录服务暂时不可用，请稍后重试", 502);
  }
  if (!res.ok) {
    throw new BusinessError(ERROR_CODES.INTERNAL_ERROR, "微信登录服务暂时不可用，请稍后重试", 502);
  }

  let payload: { openid?: string; unionid?: string; errcode?: number };
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    throw new BusinessError(ERROR_CODES.INTERNAL_ERROR, "微信登录服务暂时不可用，请稍后重试", 502);
  }
  if (payload.errcode || !payload.openid) {
    // 不把微信 errmsg / code 返回给客户端，避免泄露配置与 openid 信息
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "微信登录失败，请重试", 401);
  }
  return { openId: payload.openid, unionId: payload.unionid ?? null };
}
