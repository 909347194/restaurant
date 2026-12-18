import { z } from "zod";

/** 统一响应结构：成功 data 有值；失败 data 为空、message 承载可读错误信息（与后端规范一致，不设 details） */
export const apiResponseSchema = <T extends z.ZodTypeAny>(data: T) =>
  z.object({
    code: z.number().int(),
    data: data.nullable(),
    message: z.string(),
  });

export type ApiResponse<T> = {
  code: number;
  data: T | null;
  message: string;
};

/** 示范：下单入参 schema（详细设计阶段按《业务场景与领域设计》5 节展开） */
export const createOrderSchema = z.object({
  tableSessionId: z.string().min(1),
  items: z
    .array(
      z.object({
        dishId: z.string().min(1),
        quantity: z.number().int().positive(),
        remark: z.string().max(100).optional(),
      }),
    )
    .min(1),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
