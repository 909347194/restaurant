/// <reference types="@tarojs/taro" />

declare module "*.png";
declare module "*.jpg";
declare module "*.jpeg";
declare module "*.gif";
declare module "*.svg";

declare namespace NodeJS {
  interface ProcessEnv {
    /** Taro 构建目标端（编译期注入） */
    TARO_ENV: "weapp" | "alipay" | "tt" | "h5" | "swan" | "jd" | "qq" | "ks" | "lark";
    /** 顾客端 API 基础地址（见 .env.example） */
    TARO_APP_API_BASE_URL?: string;
  }
}