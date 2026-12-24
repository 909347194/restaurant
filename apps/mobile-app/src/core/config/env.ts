import Constants from "expo-constants";
import { z } from "zod";

/**
 * 启动即校验的运行期配置（单一出口）。
 *
 * 为什么不在业务里直接读 process.env：EXPO_PUBLIC_* 会在打包时被内联替换，
 * 一旦拼错一个字母，得到的是 undefined 而不是报错——最后表现为「所有请求打到一个
 * 空域名 + 无限重试」。这里用 Zod 在模块加载时把关，配置错就立刻抛错，问题一眼可见。
 */
const extraSchema = z.object({
  /** 例：https://api.example.com/api/v1（含版本前缀，与后端 API_VERSION 对齐） */
  apiBaseUrl: z.string().url("apiBaseUrl 必须是完整 URL"),
  /** Socket.IO 服务端根地址（不带 /api/v1） */
  socketUrl: z.string().url("socketUrl 必须是完整 URL"),
  /** 顾客点单页地址（web-consumer H5 根地址，不含 /scan；点单模式 WebView 只加载这一域名） */
  consumerAppUrl: z.string().url("consumerAppUrl 必须是完整 URL"),
  /** 管理端地址（web-management 根地址；门店后厨列内嵌免登录 KDS 看板用，WebView 只加载 /kds/entry） */
  managementAppUrl: z.string().url("managementAppUrl 必须是完整 URL"),
  appVariant: z.enum(["development", "preview", "production"]),
});

const parsed = extraSchema.safeParse(Constants.expoConfig?.extra ?? {});

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("；");
  throw new Error(`应用配置无效（app.config.ts → extra）：${details}`);
}

export const env = {
  ...parsed.data,
  isDev: parsed.data.appVariant === "development",
} as const;

/** 结构化日志出口：开发期打点，生产期只保留 warn 以上，避免泄漏敏感上下文 */
export const logger = {
  debug(...args: unknown[]): void {
    // eslint-disable-next-line no-console -- 开发期调试日志，生产期不上报
    if (env.isDev) console.log("[mobile]", ...args);
  },
  warn(...args: unknown[]): void {
    console.warn("[mobile]", ...args);
  },
};
