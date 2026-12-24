/** session 模块 Zod 出入参：直接从 shared 透传，口径唯一。 */
export {
  createTableSessionSchema,
  updateTableSessionSchema,
  mergeTableSessionSchema,
  listTableSessionsQuerySchema,
  qrOpenTableSessionSchema,
  qrOpenTableSessionResultSchema,
  tableQrSchema,
  setServedItemsSchema,
  type CreateTableSessionInput,
  type UpdateTableSessionInput,
  type MergeTableSessionInput,
  type ListTableSessionsQuery,
  type QrOpenTableSessionInput,
  type QrOpenTableSessionResult,
  type TableQr,
  type SetServedItemsInput,
} from "@restaurant/shared";
