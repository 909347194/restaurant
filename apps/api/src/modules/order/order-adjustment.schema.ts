/** 售后调整 Zod 出入参：直接从 shared 透传，口径唯一。 */
export {
  createOrderAdjustmentSchema,
  listOrderAdjustmentsQuerySchema,
  type CreateOrderAdjustmentInput,
  type ListOrderAdjustmentsQuery,
} from "@restaurant/shared";
