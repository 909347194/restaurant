import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Expo 应用配置（托管工作流）。
 *
 * 三套变体共用一份代码，靠 APP_VARIANT 区分：development / preview / production。
 * 变体只影响「包名后缀、应用名、渠道、接口地址」，不影响业务代码分支——
 * 业务代码永远不读 APP_VARIANT 做逻辑判断，只在 env.ts 里作为元信息暴露。
 *
 * 接口地址：只有 development 内置本机默认值；preview / production **必须**由
 * EXPO_PUBLIC_API_URL 显式提供（EAS 环境变量或 .env.local），本文件不内置任何
 * 占位域名——缺配置就让构建当场失败，而不是打出一个指向死域名的包。
 * 地址同时写进 extra，是为了让 env.ts 在启动时用 Zod 再校验一次（失败即抛错，
 * 而不是发出一个 404 请求还静默重试）。
 */

/**
 * 应用身份（唯一口径：改包名 / slug 只改这里）。
 *
 * - bundleId 用反向域名；当前没有自有域名，取与目录名、npm 包名一致的稳定命名空间。
 *   一旦在 App Store Connect / Play Console 创建应用，**生产包名永不再改**（改了等于换一个 App）。
 * - slug 在 EAS 创建项目后不可变更；scheme 用于深链（restaurant://...）。
 */
const APP_IDENTITY = {
  bundleId: "com.restaurant.mobileapp",
  slug: "restaurant-mobile-app",
  scheme: "restaurant",
} as const;

type AppVariant = "development" | "preview" | "production";

const APP_VARIANT = (process.env.APP_VARIANT ?? "development") as AppVariant;

const VARIANT_META: Record<AppVariant, { bundleSuffix: string; displayName: string }> = {
  development: { bundleSuffix: ".dev", displayName: "门店宝(开发)" },
  preview: { bundleSuffix: ".preview", displayName: "门店宝(预发)" },
  production: { bundleSuffix: "", displayName: "门店宝" },
};

const DEV_API_BASE_URL = "http://127.0.0.1:3000/api/v1";
/**
 * 本机跑 web-consumer 时的默认地址。必须用 localhost 而不是 127.0.0.1：
 * 后端 CONSUMER_APP_BASE_URL 的默认值是 http://localhost:5175，签发的桌码 scanUrl
 * 也用它；App 的同源校验按 host 字面量比较，写成 127.0.0.1 会把本机桌码判成"外站码"。
 */
const DEV_CONSUMER_APP_URL = "http://localhost:5175";
/** 本机跑 web-management 时的默认地址（门店「后厨」列内嵌 KDS 免登录入口） */
const DEV_MANAGEMENT_APP_URL = "http://localhost:5173";

const meta = VARIANT_META[APP_VARIANT];

/** 去掉 apiBaseUrl 的 /api/v1 后缀，得到 socket.io 可用的服务端根地址 */
function stripApiPath(apiBaseUrl: string): string {
  return apiBaseUrl.replace(/\/api\/v1\/?$/, "");
}

/**
 * 解析 API 地址。规则：
 * 1. 显式提供的 EXPO_PUBLIC_API_URL 优先，且必须以 /api/v1 结尾
 *    （http client 的 baseURL 已含前缀，业务路径不再重复带版本段）；
 * 2. 未提供时只有 development 回落到本机默认值；
 * 3. preview / production 缺失即抛错——构建失败好过发一个连不上的包。
 */
function resolveApiBaseUrl(): string {
  const raw = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (raw) {
    const normalized = raw.replace(/\/+$/, "");
    if (!normalized.endsWith("/api/v1")) {
      throw new Error(
        `EXPO_PUBLIC_API_URL 必须以 /api/v1 结尾（当前值：${raw}）。` +
          "例：https://api.<域名>/api/v1",
      );
    }
    return normalized;
  }
  if (APP_VARIANT !== "development") {
    throw new Error(
      `APP_VARIANT=${APP_VARIANT} 缺少 EXPO_PUBLIC_API_URL：预发/生产不内置占位域名。` +
        "请在 EAS 构建环境变量或本地 .env.local 中提供（例：https://api.<域名>/api/v1）。",
    );
  }
  return DEV_API_BASE_URL;
}

/** Socket.IO 根地址：显式 EXPO_PUBLIC_SOCKET_URL 优先，否则从 API 地址去掉 /api/v1 */
function resolveSocketUrl(apiBaseUrl: string): string {
  const raw = process.env.EXPO_PUBLIC_SOCKET_URL?.trim();
  return (raw || stripApiPath(apiBaseUrl)).replace(/\/+$/, "");
}

/**
 * 解析顾客点单页（web-consumer H5）地址。点单模式在 App 内是 WebView 壳：
 * 只加载这一域名的页面，扫码得到的桌码也必须与它同源。
 * 与 API 地址同规则：只有 development 有本机默认值，preview / production 缺失即抛错。
 */
function resolveConsumerAppUrl(): string {
  const raw = process.env.EXPO_PUBLIC_CONSUMER_APP_URL?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  if (APP_VARIANT !== "development") {
    throw new Error(
      `APP_VARIANT=${APP_VARIANT} 缺少 EXPO_PUBLIC_CONSUMER_APP_URL：顾客点单模式需要点单页地址。` +
        "请在 EAS 构建环境变量或本地 .env.local 中提供（例：https://order.<域名>）。",
    );
  }
  return DEV_CONSUMER_APP_URL;
}

/**
 * 解析管理端（web-management）地址：门店「后厨」列用 WebView 打开 `/kds/entry` 免登录看板。
 * 与点单页同规则：只有 development 有本机默认值，preview / production 缺失即抛错。
 */
function resolveManagementAppUrl(): string {
  const raw = process.env.EXPO_PUBLIC_MANAGEMENT_APP_URL?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  if (APP_VARIANT !== "development") {
    throw new Error(
      `APP_VARIANT=${APP_VARIANT} 缺少 EXPO_PUBLIC_MANAGEMENT_APP_URL：门店后厨看板需要管理端地址。` +
        "请在 EAS 构建环境变量或本地 .env.local 中提供（例：https://admin.<域名>）。",
    );
  }
  return DEV_MANAGEMENT_APP_URL;
}

const apiBaseUrl = resolveApiBaseUrl();
const socketUrl = resolveSocketUrl(apiBaseUrl);
const consumerAppUrl = resolveConsumerAppUrl();
const managementAppUrl = resolveManagementAppUrl();

/** EAS 项目 ID 由 `eas init` 生成后经 EAS 环境变量注入，不进仓库；未配置时不写空字段 */
const easProjectId = process.env.EAS_PROJECT_ID?.trim() || undefined;

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: meta.displayName,
  slug: APP_IDENTITY.slug,
  version: "1.0.0",
  // 横屏适配：允许随系统自动旋转（竖屏仍是默认体验，宽屏档布局见 src/core/ui/responsive.ts）。
  // 锁 "portrait" 会让横屏看销售趋势 / 把手机摆桌上扫码点单的场景直接不可用。
  orientation: "default",
  scheme: APP_IDENTITY.scheme,
  userInterfaceStyle: "automatic",
  icon: "./assets/images/icon.png",
  ios: {
    bundleIdentifier: `${APP_IDENTITY.bundleId}${meta.bundleSuffix}`,
    buildNumber: "1",
    supportsTablet: true,
    infoPlist: {
      // 店内签到需要定位与相机扫码（桌码）；拍照发图、保存相册、语音对讲均需写明用途，
      // 否则 App Store 审核以「未说明用途」驳回。
      NSLocationWhenInUseUsageDescription: "用于店内签到打卡与上门桌位定位，不在后台采集位置。",
      NSCameraUsageDescription: "用于扫描桌台二维码进入点单，以及门店群聊与顾客接待拍照发送图片。",
      NSPhotoLibraryUsageDescription: "用于上传排班调休等申请所需的凭证图片，以及保存门店群聊与顾客接待图片。",
      NSPhotoLibraryAddUsageDescription: "用于将门店群聊与顾客接待中的图片保存到手机相册。",
      NSMicrophoneUsageDescription:
        "用于门店群聊长按输入框发送语音对讲（仅实时播放，不保存录音）。",
    },
  },
  android: {
    package: `${APP_IDENTITY.bundleId}${meta.bundleSuffix}`,
    versionCode: 1,
    adaptiveIcon: {
      foregroundImage: "./assets/images/adaptive-icon.png",
      backgroundColor: "#089151",
    },
    // RECORD_AUDIO 用于门店群语音对讲；相册读写权限由 expo-media-library 插件按需补齐
    permissions: [
      "ACCESS_COARSE_LOCATION",
      "ACCESS_FINE_LOCATION",
      "CAMERA",
      "RECORD_AUDIO",
    ],
  },
  web: {
    bundler: "metro",
    output: "static",
    favicon: "./assets/images/favicon.png",
  },
  plugins: [
    "expo-router",
    "expo-font",
    "expo-image",
    // SDK 58 起 expo-status-bar 需要显式登记插件（npx expo install --fix 的提示）
    "expo-status-bar",
    [
      "expo-splash-screen",
      {
        image: "./assets/images/splash-icon.png",
        imageWidth: 200,
        resizeMode: "contain",
        backgroundColor: "#089151",
        dark: { backgroundColor: "#151619" },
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
      "expo-camera",
      {
        // 扫码场景只申请相机；
        // 注意：不能在这里永久禁用麦克风（expo-image-picker 插件也不能传 microphonePermission:false，
        // 否则会 withBlockedPermissions 掉 RECORD_AUDIO），门店群语音对讲需要 RECORD_AUDIO / NSMicrophoneUsageDescription。
        cameraPermission: "用于扫描桌台二维码进入顾客点单、门店群聊与顾客接待拍照。",
        microphonePermission: "用于门店群聊语音对讲（仅实时播放，不保存录音）。",
        recordAudioAndroid: true,
      },
    ],
    [
      "expo-image-picker",
      {
        // 只用系统相机拍照发送；相册选择仅留给其他业务入口，这里不额外申请读取权限。
        cameraPermission: "用于门店群聊与顾客接待拍照发送图片。",
        photosPermission: "用于从相册选择图片（含顾客接待发送图片）。",
        microphonePermission: "用于门店群聊语音对讲（仅实时播放，不保存录音）。",
      },
    ],
    [
      "expo-media-library",
      {
        // 长按群聊/顾客接待图片 → 保存到手机相册：只申请写入权限（granularPermissions 仅 photo）
        photosPermission: "用于访问相册以保存门店群聊与顾客接待图片。",
        savePhotosPermission: "用于将门店群聊与顾客接待图片保存到手机相册。",
        granularPermissions: ["photo"],
        isAccessMediaLocationEnabled: false,
      },
    ],
    [
      "expo-audio",
      {
        // 语音对讲只在页面打开时实时录制/播放，不申请后台录音/后台播放能力
        microphonePermission: "用于门店群聊长按输入框发送语音对讲（仅实时播放，不保存录音）。",
        recordAudioAndroid: true,
        enableBackgroundRecording: false,
        enableBackgroundPlayback: false,
      },
    ],
    [
      "expo-notifications",
      {
        // 排班 / 考勤 / 公告走推送；图标为纯白剪影
        icon: "./assets/images/notification-icon.png",
        color: "#089151",
        // App 自带轻提示音（柔和双音，不用系统默认铃音；需重新构建二进制才生效）
        sounds: ["./assets/sounds/gentle_chime.wav", "./assets/sounds/guest_chat_alert.wav"],
      },
    ],
  ],
  experiments: {
    // 暂不开 typedRoutes：类型需先跑一次 expo start 生成，会让 CI 的 tsc 误报
    typedRoutes: false,
  },
  extra: {
    apiBaseUrl,
    socketUrl,
    consumerAppUrl,
    managementAppUrl,
    appVariant: APP_VARIANT,
    ...(easProjectId ? { eas: { projectId: easProjectId } } : {}),
  },
});
