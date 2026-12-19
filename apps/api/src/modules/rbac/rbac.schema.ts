/** rbac 模块的 schema 门面：校验规则来自 @restaurant/shared（前后端同一份）。 */
export {
  rbacConfigSchema,
  setRolePermissionsSchema,
  setRoleInheritsSchema,
  rbacResetResultSchema,
  type RbacConfig,
  type SetRolePermissionsInput,
  type SetRoleInheritsInput,
  type RbacResetResult,
} from "@restaurant/shared";
