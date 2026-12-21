import { z } from "zod";
import {
  OPERATION_LOG_ACTION_TYPES,
  OPERATION_LOG_TARGET_TYPES,
} from "../constants/operation-log.js";
import { pageQuerySchema } from "./api.js";
import { writeSourceSchema } from "./source.js";

/**
 * 操作日志输出：一条关键动作的完整留痕。
 * before/after 用结构化 JSON 文本存语义值（如旧价/新价、原状态/新状态），映射展示由前端按 action 解释。
 */
export const operationLogSchema = z.object({
  id: z.string(),
  /** 门店归属：总部级动作（如角色权限配置变更）为 null */
  storeId: z.string().nullable(),
  /** 门店名（列表查询时联表带出，便于管理端直接展示） */
  storeName: z.string().optional(),
  action: z.enum(OPERATION_LOG_ACTION_TYPES),
  targetType: z.enum(OPERATION_LOG_TARGET_TYPES),
  targetId: z.string(),
  /** 关联业务单号/名称快照（下单时写入，不随主数据改名变化） */
  targetLabel: z.string(),
  /** 变更前语义快照（JSON 字符串）；无「前值」的动作可空 */
  before: z.string().nullable(),
  /** 变更后语义快照（JSON 字符串） */
  after: z.string().nullable(),
  /** 操作说明/原因（如改价原因、免单理由） */
  reason: z.string().nullable(),
  operatorId: z.string(),
  operatorName: z.string(),
  /** 资金复核人（退款/免单双人留痕）；普通动作为空 */
  approverId: z.string().nullable(),
  approverName: z.string().nullable(),
  /** 写操作来源端：web / desktop-workbench / mobile-app / system（unknown=历史数据） */
  source: writeSourceSchema,
  createdAt: z.string(),
});
export type OperationLog = z.infer<typeof operationLogSchema>;

/** 操作日志查询：按范围 + 门店 / 动作 / 对象 / 时间区间过滤。 */
export const listOperationLogsQuerySchema = pageQuerySchema.extend({
  storeId: z.string().uuid("门店 ID 须为 UUID").optional(),
  action: z.enum(OPERATION_LOG_ACTION_TYPES).optional(),
  targetType: z.enum(OPERATION_LOG_TARGET_TYPES).optional(),
  targetId: z.string().uuid("对象 ID 须为 UUID").optional(),
  /** 写操作来源端过滤（追查「这次改动来自哪一端」） */
  source: writeSourceSchema.optional(),
  /** ISO 日期（YYYY-MM-DD），按北京时间自然日过滤 */
  from: z.string().date().optional(),
  to: z.string().date().optional(),
});
export type ListOperationLogsQuery = z.infer<typeof listOperationLogsQuerySchema>;
