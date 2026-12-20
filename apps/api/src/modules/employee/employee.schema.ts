/** employee 模块 Zod 出入参：全部来自 @restaurant/shared（前后端同一份规则）。 */
export {
  createEmployeeSchema,
  updateEmployeeSchema,
  listEmployeesQuerySchema,
  resetPasswordSchema,
  changePasswordSchema,
  setFundPinSchema,
  type CreateEmployeeInput,
  type UpdateEmployeeInput,
  type ListEmployeesQuery,
  type ResetPasswordInput,
  type ChangePasswordInput,
  type SetFundPinInput,
} from "@restaurant/shared";
