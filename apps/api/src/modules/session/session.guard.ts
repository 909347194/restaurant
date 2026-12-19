/**
 * 桌台会话写守卫：供 order 模块在「下单挂接会话」的事务内调用。
 * 独立成文件避免 order ↔ session 模块循环依赖（session 依赖 order 做订单聚合/详情）。
 * 事务内 SELECT ... FOR UPDATE 锁会话行：与结账/并台/换桌串行，避免「刚结账又点单」的竞态。
 */
import { eq } from "drizzle-orm";
import { ERROR_CODES } from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import type { db } from "../../infra/db/client.js";
import { diningTables } from "../store/store.table.js";
import { tableSessions, type TableSessionRow } from "./table-session.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface AttachedSession {
  sessionId: string;
  tableId: string;
  tableName: string;
}

/**
 * 校验并锁定会话（供订单挂接）：
 * - 仅堂食单可挂接会话（外带单没有桌台概念）；
 * - 会话须存在、属于下单门店、状态为 OPEN（已结账/已清台/已放弃都不可再加菜）。
 * 返回会话与桌台信息，调用方用 tableName 回填订单的 table_no 快照。
 */
export async function attachOrderToSessionTx(
  tx: DbTx,
  input: { sessionId: string; storeId: string; dineType: string },
): Promise<AttachedSession> {
  if (input.dineType !== "DINE_IN") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅堂食订单可挂接桌台会话", 400);
  }
  const [locked] = await tx
    .select()
    .from(tableSessions)
    .where(eq(tableSessions.id, input.sessionId))
    .for("update");
  if (!locked) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  }
  const session = locked as TableSessionRow;
  if (session.storeId !== input.storeId) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "桌台会话不属于该门店", 400);
  }
  if (session.status !== "OPEN") {
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      `桌台会话当前状态「${session.status}」不可点单，仅用餐中会话可加菜`,
      409,
    );
  }
  const [table] = await tx
    .select({ name: diningTables.name })
    .from(diningTables)
    .where(eq(diningTables.id, session.tableId))
    .limit(1);
  if (!table) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "会话关联的桌台档案不存在", 404);
  }
  return { sessionId: session.id, tableId: session.tableId, tableName: table.name };
}
