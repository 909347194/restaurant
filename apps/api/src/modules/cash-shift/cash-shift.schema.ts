/** cash-shift 模块 Zod 出入参：直接从 shared 透传，口径唯一。 */
export {
  createCashShiftSchema,
  listCashShiftsQuerySchema,
  type CreateCashShiftInput,
  type ListCashShiftsQuery,
} from "@restaurant/shared";
