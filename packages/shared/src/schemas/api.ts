import { z } from "zod";

/** 统一响应结构校验器：成功 data 有值；失败 data 为空、message 承载可读错误（不设 details） */
export const apiResponseSchema = <T extends z.ZodTypeAny>(data: T) =>
  z.object({
    code: z.number().int(),
    data: data.nullable(),
    message: z.string(),
  });

/** 分页查询参数（统一 page 从 1 起、pageSize 上限 100） */
export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PageQueryInput = z.infer<typeof pageQuerySchema>;

/** 路径参数里的业务 ID（统一 cuid/uuid 字符串形态，一期非空即可） */
export const idParamSchema = z.object({
  id: z.string().min(1),
});
