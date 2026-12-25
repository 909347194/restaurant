/** order 模块 Zod 出入参：直接从 shared 透传，口径唯一。 */
export {
  createOrderSchema,
  listOrdersQuerySchema,
  payOrderSchema,
  setServedItemsSchema,
  updateOrderStatusSchema,
  voidOrderItemSchema,
  type CreateOrderInput,
  type ListOrdersQuery,
  type PayOrderInput,
  type SetServedItemsInput,
  type UpdateOrderStatusInput,
  type VoidOrderItemInput,
} from "@restaurant/shared";
