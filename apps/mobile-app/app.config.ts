import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Expo 应用配置（托管工作流）。
 *
 * 三套变体共用一份代码，靠 APP_VARIANT 区分：development / preview / production。
 * 变体只影响「包名后缀、应用名、渠道、默认接口地址」，不影响业务代码分支——
 * 业务代码永远不读 APP_VARIANT 做逻辑判断，只在 env.ts 里作为元信息暴露。
 *
 * 接口地址优先级：EAS 环境变量 EXPO_PUBLIC_API_URL > 本文件按变体的默认值。
 * 之所以同时写进 extra，是为了让 env.ts 在启动时用 Zod 校验一次（失败即白屏报错，
 * 而不是发出一个 404 请求还静默重试）。
 */
const APP_VARIANT = (process.env.APP_VARIANT ?? "development") as
  | "development"
  | "preview"
  | "production";

const VARIANT_META = {
  development: {
    bundleSuffix: ".dev",
    displayName: "门店宝(开发)",
    apiBaseUrl: "http://127.0.0.1:3000/api/v1",
    socketUrl: "http://127.0.0.1:3000",
  },
  preview: {
    bundleSuffix: ".preview",
    displayName: "门店宝(预发)",
    apiBaseUrl: "https://api-preview.example.com/api/v1",
    socketUrl: "https://api-preview.example.com",
  },
  production: {
    bundleSuffix: "",
    displayName: "门店宝",
    apiBaseUrl: "https://api.example.com/api/v1",
    socketUrl: "https://api.example.com",
  },
} as const;

const meta = VARIANT_META[APP_VARIANT];

/** 去掉 apiBaseUrl 的 /api/v1 后缀，得到 socket.io 可用的服务端根地址 */
function stripApiPath(apiBaseUrl: string): string {
  return apiBaseUrl.replace(/\/api\/v1\/?$/, "");
}

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: meta.displayName,
  slug: "restaurant-mobile",
  version: "1.0.0",
  orientation: "portrait",
  scheme: "restaurant",
  userInterfaceStyle: "automatic",
  icon: "./assets/images/icon.png",
  ios: {
    bundleIdentifier: `com.restaurant.mobile${meta.bundleSuffix}`,
    buildNumber: "1",
    supportsTablet: true,
    infoPlist: {
      // 店内签到需要定位与相机扫码（桌码）；两项权限文案必须写清用途，
      // 否则 App Store 审核以「未说明用途」驳回。
      NSLocationWhenInUseUsageDescription: "用于店内签到打卡与上门桌位定位，不在后台采集位置。",
      NSCameraUsageDescription: "用于扫描桌台二维码进入点单与快速定位桌位。",
      NSPhotoLibraryUsageDescription: "用于上传排班调休等申请所需的凭证图片。",
    },
  },
  android: {
    package: `com.restaurant.mobile${meta.bundleSuffix}`,
    versionCode: 1,
    adaptiveIcon: {
      foregroundImage: "./assets/images/adaptive-icon.png",
      backgroundColor: "#0f172a",
    },
    permissions: ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION", "CAMERA"],
  },
  web: {
    bundler: "metro",
    output: "static",
    favicon: "./assets/images/favicon.png",
  },
  plugins: [
    "expo-router",
    "expo-font",
    [
      "expo-splash-screen",
      {
        image: "./assets/images/splash-icon.png",
        imageWidth: 200,
        resizeMode: "contain",
        backgroundColor: "#0f172a",
        dark: { backgroundColor: "#0f172a" },
      },
    ],
    [
      "expo-secure-store",
      {
        // 令牌只落 Keychain / Keystore，不进 AsyncStorage 明文
        configureAndroidBackup: true,
        faceIDPermission: "用于快速解锁本机已保存的登录态。",
      },
    ],
    [
      "expo-location",
      {
        locationWhenInUsePermission: "用于店内签到打卡与桌位定位。",
        isAndroidBackgroundLocationEnabled: false,
      },
    ],
    [
      "expo-notifications",
      {
        // 排班变更、公告、代客点单提醒走推送；图标为纯白剪影
        icon: "./assets/images/notification-icon.png",
        color: "#0f172a",
      },
    ],
  ],
  experiments: {
    // 暂不开 typedRoutes：类型需先跑一次 expo start 生成，会让 CI 的 tsc 误报
    typedRoutes: false,
  },
  extra: {
    apiBaseUrl: process.env.EXPO_PUBLIC_API_URL ?? meta.apiBaseUrl,
    socketUrl: process.env.EXPO_PUBLIC_SOCKET_URL ?? stripApiPath(process.env.EXPO_PUBLIC_API_URL ?? meta.apiBaseUrl),
    appVariant: APP_VARIANT,
    eas: {
      // 由 `eas init` 回填
      projectId: process.env.EAS_PROJECT_ID,
    },
  },
});
