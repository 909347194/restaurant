/**
 * 平台适配层统一出口：页面/模块只从 `@/platform` 引入能力，不直接碰 Taro 平台 API。
 * Taro 在编译期按目标端优先解析 `*.weapp.ts` / `*.alipay.ts` / `*.tt.ts` 多端文件；
 * 页面不感知差异，新增小程序平台时只补对应后缀文件 + 在 package.json 增加平台依赖与命令。
 */
export { authAdapter, type AuthAdapter, type AuthLoginPayload } from "./auth";
export {
  httpAdapter,
  setMemberUnauthorizedHandler,
  setUnauthorizedHandler,
} from "./request";
export { scanAdapter, type ScanAdapter } from "./scan";
export { storageAdapter } from "./storage";
export { realtimeAdapter } from "./realtime";
export { themeAdapter, type PlatformTheme, type ThemeAdapter } from "./theme";