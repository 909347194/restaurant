/**
 * 平台适配层统一出口：页面/模块只从 `@/platform` 引入能力，不直接碰 Taro 平台 API。
 * 适配器统一使用 Taro 跨端 API（login / scanCode / storage / setNavigationBarColor / connectSocket），
 * 平台差异（clientPlatform、登录渠道、用户可见文案）集中在 `shared/config/env.ts` 按 TARO_ENV 映射；
 * 如未来某个端出现无法统一的差异，再在适配器同目录增加 `*.weapp.ts` / `*.alipay.ts` / `*.tt.ts` 覆盖，业务层无感。
 */
export { authAdapter, type AuthAdapter, type AuthLoginPayload } from "./auth";
export {
  httpAdapter,
  setMemberUnauthorizedHandler,
  setUnauthorizedHandler,
} from "./request";
export { isScanCancelError, scanAdapter, type ScanAdapter } from "./scan";
export { storageAdapter } from "./storage";
export { realtimeAdapter } from "./realtime";
export { themeAdapter, type PlatformTheme, type ThemeAdapter } from "./theme";
export { onlinePaymentAdapter } from "./payment";
