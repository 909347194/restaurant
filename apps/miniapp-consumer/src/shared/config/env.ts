/** 顾客端 API 基础地址（Taro 仅注入 TARO_APP_ 前缀的环境变量，见 .env.example） */
export const API_BASE_URL: string = process.env.TARO_APP_API_BASE_URL ?? "";

/** 当前编译目标端 */
export const TARO_ENV_NAME: string = process.env.TARO_ENV;

export const IS_WECHAT_MINI = TARO_ENV_NAME === "weapp";