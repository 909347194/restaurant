import { z } from "zod";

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
