import pino from "pino";

/**
 * 日志：开发 pretty，生产结构化 JSON（后端规范 8 节）。
 * 脱敏、日志采集平台选型留到详细设计。
 */
export const pinoLogger = pino({
  level: process.env.NODE_ENV === "production" ? "info" : "debug",
  transport:
    process.env.NODE_ENV === "production"
      ? undefined
      : { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } },
});
