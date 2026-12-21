/**
 * 操作日志记录门面（供各业务模块写入点调用）：
 * - recordOperationLogTx(tx, entry)：业务写入点在自己的事务内调用，与业务写同生共死（不会漏记或记了但业务失败）；
 * - 只登记关键动作：改价 / 免单 / 退款 / 退菜 / 取消订单 / 沽清售罄 / 权限配置变更。全接口流水不做（噪音大、查询无重点）；
 * - 审计是旁路：调用方接住异常只告警，绝不因日志失败回滚业务。
 */
import type { OperationLogActionType, OperationLogTargetType, WriteSource } from "@restaurant/shared";
import { WRITE_SOURCE } from "@restaurant/shared";
import { currentWriteSource } from "../../core/auth/token-source.js";
import { db } from "../../infra/db/client.js";
import { operationLogs } from "./operation-log.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface OperationLogEntry {
  /** 门店归属：总部级动作传 null */
  storeId: string | null;
  action: OperationLogActionType;
  targetType: OperationLogTargetType;
  targetId: string;
  targetLabel: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  operatorId: string;
  operatorName: string;
  /** 资金复核人（退款/免单必填，双人留痕）；其余动作不传 */
  approverId?: string | null;
  approverName?: string | null;
  /** 写操作来源端：缺省由服务端从令牌/上下文推导（currentWriteSource），调用方仅在系统代办场景显式覆盖 */
  source?: WriteSource;
}

function toRow(entry: OperationLogEntry) {
  return {
    storeId: entry.storeId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    targetLabel: entry.targetLabel,
    before: entry.before ?? null,
    after: entry.after ?? null,
    reason: entry.reason?.trim() ? entry.reason.trim().slice(0, 300) : null,
    operatorId: entry.operatorId,
    operatorName: entry.operatorName,
    approverId: entry.approverId ?? null,
    approverName: entry.approverName ?? null,
    // 来源端统一在门面收口：所有调用点自动带上「这次写来自哪一端」，不依赖各业务点各自传
    source: entry.source ?? currentWriteSource() ?? WRITE_SOURCE.UNKNOWN,
  };
}

/** 事务内记录一条操作日志（与业务写同事务，业务回滚则日志一并回滚）。 */
export async function recordOperationLogTx(tx: DbTx, entry: OperationLogEntry): Promise<void> {
  await tx.insert(operationLogs).values(toRow(entry));
}

/** 非事务场景直接记录一条操作日志（如事务外补记）。 */
export async function recordOperationLog(entry: OperationLogEntry): Promise<void> {
  await db.insert(operationLogs).values(toRow(entry));
}
