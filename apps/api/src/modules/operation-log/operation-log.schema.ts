/** operation-log 模块的 schema 门面：校验规则来自 @restaurant/shared（前后端同一份）。 */
import { z } from "zod";

export {
  operationLogSchema,
  listOperationLogsQuerySchema,
  type OperationLog,
  type ListOperationLogsQuery,
} from "@restaurant/shared";

/** 切店留痕入参：两端门店都必须是 UUID；操作人由服务端从身份取，不信任客户端。 */
export const recordStoreSwitchSchema = z.object({
  fromStoreId: z.string().uuid().nullable().optional(),
  toStoreId: z.string().uuid(),
});
export type RecordStoreSwitchInput = z.infer<typeof recordStoreSwitchSchema>;
