/** session 模块 Zod 出入参：直接从 shared 透传，口径唯一。 */
export {
  createTableSessionSchema,
  updateTableSessionSchema,
  mergeTableSessionSchema,
  listTableSessionsQuerySchema,
  type CreateTableSessionInput,
  type UpdateTableSessionInput,
  type MergeTableSessionInput,
  type ListTableSessionsQuery,
} from "@restaurant/shared";
