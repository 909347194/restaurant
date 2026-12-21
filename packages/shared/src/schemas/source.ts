import { z } from "zod";
import { WRITE_SOURCE, WRITE_SOURCES, type WriteSource } from "../constants/source.js";

/** 写操作来源端枚举（服务端从令牌/上下文推导，见 constants/source.ts） */
export const writeSourceSchema = z.enum(WRITE_SOURCES as [WriteSource, ...WriteSource[]]);

/** 列表查询的来源端过滤（单个来源） */
export const writeSourceFilterSchema = z
  .enum([...WRITE_SOURCES] as [WriteSource, ...WriteSource[]])
  .optional();
export { WRITE_SOURCE };
