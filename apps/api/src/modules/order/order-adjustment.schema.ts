/** 售后调整 Zod 出入参：直接从 shared 透传，口径唯一。 */
export {
  createOrderAdjustmentSchema,
  listOrderAdjustmentsQuerySchema,
  type CreateOrderAdjustmentInput,
  type ListOrderAdjustmentsQuery,
} from "@restaurant/shared";

/** 当班汇总查询：店长/经理传本店 ID，超管可查范围内门店（财务已收口为只读报表）。 */
import { z } from "zod";
export const dailyAdjustmentSummaryQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
});
