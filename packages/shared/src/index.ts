/**
 * packages/shared —— 类型、常量、Zod schema 与可复用业务逻辑的唯一来源。
 * 后端与四端共同引用，杜绝类型漂移。
 */
export * from "./constants/index.js";
export * from "./schemas/index.js";
