/**
 * session 业务逻辑：开台 / 换桌 / 并台 / 结账 / 清台 / 列表详情 / 幽灵会话释放。
 * 状态机：OPEN（用餐中）→ SETTLED（待清台）→ CLOSED（已清台）；超时未落单 → ABANDONED。
 * 权限：写操作按 POS_ACCESS（路由层 requirePermission）+ store.scope 数据范围双闸；
 *       金额/订单聚合由 order 模块统一口径（跨模块经 order.index 门面）。
 */
import {
  ERROR_CODES,
  TABLE_SESSION_IDLE_TIMEOUT_MINUTES,
  TABLE_SESSION_STATUS_LABELS,
  type CreateTableSessionInput,
  type ListTableSessionsQuery,
  type MergeTableSessionInput,
  type Order,
  type SetKitchenHoldInput,
  type SetServedItemsInput,
  type TableSession,
  type TableSessionStatus,
  type UpdateTableSessionInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import { emitToConsumerSession, emitToStore } from "../../infra/socket/socket.gateway.js";
import { SOCKET_EVENTS } from "@restaurant/shared";
import { getAuthState } from "../employee/employee.index.js";
import { notifyGuestChatSessionClosed } from "../guest-chat/guest-chat.index.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import {
  aggregateOrdersBySessions,
  completeSessionOrdersInTx,
  countUnpaidOrdersInTx,
  emptySessionAggregate,
  listOrdersBySession,
  listSessionIdsWithActiveOrders,
  moveOrdersToSessionInTx,
  pushKdsEvent,
  setSessionItemsServedInTx,
  setSessionKitchenHoldInTx,
} from "../order/order.index.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { toTableSession } from "./table-session.mapper.js";
import { sessionRepo, type SessionWithTable } from "./table-session.repo.js";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

function statusLabel(status: string): string {
  return TABLE_SESSION_STATUS_LABELS[status as TableSessionStatus] ?? status;
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const userId = getContext().userId;
  if (!userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前员工", 401);
  const state = await getAuthState(userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  return { id: state.authUser.id, name: state.authUser.name };
}

/**
 * 会话状态变更推送（Best-Effort）：同时通知
 * - 本桌顾客 Room（顾客页面刷新桌态/账单/菜单可见性）；
 * - 本店员工 Room（App 现场大盘失效桌态，避免只能靠轮询发现开台/结账/清台）。
 */
function notifyConsumerSession(sessionId: string, storeId: string, status: TableSessionStatus): void {
  try {
    emitToConsumerSession(sessionId, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, {
      storeId,
      sessionId,
      status,
    });
    emitToStore(storeId, SOCKET_EVENTS.STORE_SESSION_UPDATED, { storeId, sessionId, status });
  } catch {
    // 推送失败不影响已提交的业务；前端有兜底轮询
  }
}

async function buildDetail(id: string): Promise<TableSession> {
  const row = await sessionRepo.findWithTable(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  const [orders, aggregates] = await Promise.all([
    listOrdersBySession(id),
    aggregateOrdersBySessions([id]),
  ]);
  return toTableSession({
    ...row,
    aggregate: aggregates.get(id) ?? emptySessionAggregate(),
    orders,
  });
}

/** 会话列表：门店 + 可选状态；按数据范围过滤（财务/超管跨店，门店线仅本店子树） */
export async function listTableSessions(query: ListTableSessionsQuery): Promise<TableSession[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, query.storeId);
  const rows = await sessionRepo.listWithTable(query.storeId, query.status);
  const aggregates = await aggregateOrdersBySessions(rows.map((r) => r.session.id));
  return rows.map((row: SessionWithTable) =>
    toTableSession({
      ...row,
      aggregate: aggregates.get(row.session.id) ?? emptySessionAggregate(),
    }),
  );
}

/** 会话详情：带订单行快照与售后调整（点单页 / 收款页 / 管理端对账共用） */
export async function getTableSession(id: string): Promise<TableSession> {
  const row = await sessionRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, row.storeId);
  return buildDetail(id);
}

/**
 * 开台：锁桌台档案行 → 校验启用且无占用会话 → 写入 OPEN 会话。
 * 并发开同一桌由行锁 + 部分唯一索引（同桌仅一个占用态会话）双重保证，后到者 409。
 */
export async function createTableSession(input: CreateTableSessionInput): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  let sessionId: string;
  try {
    sessionId = await db.transaction(async (tx) => {
      const table = await sessionRepo.lockTableInTx(tx, input.tableId);
      if (!table) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在", 404);
      assertStoreInScope(scope, table.storeId);
      if (table.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.CONFLICT, `桌台「${table.name}」已停用，不可开台`, 409);
      }
      const occupied = await sessionRepo.findActiveByTableInTx(tx, table.id);
      if (occupied) {
        throw new BusinessError(
          ERROR_CODES.CONFLICT,
          `桌台「${table.name}」当前${statusLabel(occupied.status)}，不可重复开台`,
          409,
        );
      }
      const row = await sessionRepo.insertInTx(tx, {
        storeId: table.storeId,
        tableId: table.id,
        status: "OPEN",
        partySize: input.partySize,
        openedBy: operator.id,
        openedByName: operator.name,
        source: "POS",
        remark: input.remark?.trim() ? input.remark.trim() : null,
      });
      return row.id;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该桌台已有进行中的会话，请刷新后重试", 409);
    }
    throw err;
  }
  const detail = await buildDetail(sessionId);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  return detail;
}

/**
 * 换桌 / 改人数 / 改备注：仅 OPEN 会话可改。
 * 换桌时目标桌须启用且无占用会话（排除自身），行锁桌台档案 + 会话串行化。
 */
export async function updateTableSession(
  id: string,
  input: UpdateTableSessionInput,
): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  let moved = false;
  let partySizeChanged = false;
  await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status !== "OPEN") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，不可换桌或修改人数`,
        409,
      );
    }

    const patch: {
      tableId?: string;
      partySize?: number;
      remark?: string | null;
    } = {};
    if (input.partySize !== undefined) {
      patch.partySize = input.partySize;
      partySizeChanged = input.partySize !== session.partySize;
    }
    if (input.remark !== undefined) patch.remark = input.remark.trim() ? input.remark.trim() : null;

    if (input.tableId !== undefined && input.tableId !== session.tableId) {
      const target = await sessionRepo.lockTableInTx(tx, input.tableId);
      if (!target) throw new BusinessError(ERROR_CODES.NOT_FOUND, "目标桌台不存在", 404);
      assertStoreInScope(scope, target.storeId);
      if (target.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.CONFLICT, `目标桌台「${target.name}」已停用，不可换桌`, 409);
      }
      const occupied = await sessionRepo.findActiveByTableInTx(tx, target.id, session.id);
      if (occupied) {
        throw new BusinessError(
          ERROR_CODES.CONFLICT,
          `目标桌台「${target.name}」当前${statusLabel(occupied.status)}，不可换桌`,
          409,
        );
      }
      patch.tableId = target.id;
      // 菜随桌走：换桌时同步订单桌号快照，否则 KDS 按 table_no 分组仍挂在旧桌
      await moveOrdersToSessionInTx(tx, {
        fromSessionId: id,
        toSessionId: id,
        tableNo: target.name,
      });
      moved = true;
    }

    if (Object.keys(patch).length > 0) {
      await sessionRepo.updateInTx(tx, id, patch);
    }
  });

  const detail = await buildDetail(id);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  // 桌号或人数变更后 KDS 立即重取（否则大屏继续显示旧桌号/旧人数直到轮询）；提交后再读，确保拿到新值
  if (moved || partySizeChanged) {
    for (const order of await listOrdersBySession(id)) {
      pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
    }
  }
  return detail;
}

/**
 * 并台：目标 OPEN 会话吸收本会话全部订单，本会话置 CLOSED。
 * 订单桌号快照同步更新为目标桌（菜随桌走）；两会话按主键排序加锁避免互并死锁。
 */
export async function mergeTableSession(
  id: string,
  input: MergeTableSessionInput,
): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  if (id === input.targetSessionId) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "不可将桌台并到自身", 400);
  }

  let sourceClosedAt: Date | null = null;
  await db.transaction(async (tx) => {
    const locked = await sessionRepo.lockManyInTx(tx, [id, input.targetSessionId]);
    const source = locked.find((row) => row.id === id);
    const target = locked.find((row) => row.id === input.targetSessionId);
    if (!source) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    if (!target) throw new BusinessError(ERROR_CODES.NOT_FOUND, "目标桌台会话不存在", 404);
    assertStoreInScope(scope, source.storeId);
    assertStoreInScope(scope, target.storeId);
    if (source.storeId !== target.storeId) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅支持同门店内并台", 400);
    }
    if (source.status !== "OPEN") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `本桌会话当前${statusLabel(source.status)}，不可并台`,
        409,
      );
    }
    if (target.status !== "OPEN") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `目标桌台会话当前${statusLabel(target.status)}，仅用餐中会话可吸收并台`,
        409,
      );
    }

    const targetTableName = await sessionRepo.tableNameInTx(tx, target.tableId);
    if (!targetTableName) throw new BusinessError(ERROR_CODES.NOT_FOUND, "目标桌台档案不存在", 404);

    await moveOrdersToSessionInTx(tx, {
      fromSessionId: source.id,
      toSessionId: target.id,
      tableNo: targetTableName,
    });

    const note = `并台至${targetTableName}`;
    const mergedRemark = source.remark ? `${source.remark}；${note}` : note;
    sourceClosedAt = new Date();
    await sessionRepo.updateInTx(tx, source.id, {
      status: "CLOSED",
      closedAt: sourceClosedAt,
      // 备注列宽 200：拼接后截断，保留并台痕迹供对账追溯
      remark: mergedRemark.slice(0, 200),
    });
  });

  const targetDetail = await buildDetail(input.targetSessionId);
  notifyConsumerSession(id, targetDetail.storeId, "CLOSED");
  notifyConsumerSession(targetDetail.id, targetDetail.storeId, targetDetail.status);
  if (sourceClosedAt) {
    await notifyGuestChatSessionClosed(id, targetDetail.storeId, "CLOSED", sourceClosedAt);
  }
  return targetDetail;
}

/**
 * 结账：存在未收款订单 → 400；全部收款后置 SETTLED（已 SETTLED 幂等返回）。
 * 锁会话行后再数未收款订单：与「并发加菜」串行，杜绝结账后又挂单。
 */
export async function settleTableSession(id: string): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status === "SETTLED") return;
    if (session.status !== "OPEN") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，不可结账`,
        409,
      );
    }
    const unpaid = await countUnpaidOrdersInTx(tx, id);
    if (unpaid > 0) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `还有 ${unpaid} 张订单未收款，请先完成收款后再结账`,
        400,
      );
    }
    await sessionRepo.updateInTx(tx, id, { status: "SETTLED", settledAt: new Date() });
    // 结账即订单完成：同一事务里收口，KDS 出屏与「订单终态」不再等清台
    const completed = await completeSessionOrdersInTx(tx, { sessionId: id, now: new Date() });
    for (const order of completed) pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  });

  const detail = await buildDetail(id);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  return detail;
}

/**
 * 结账后加菜：SETTLED（待清台）→ OPEN（用餐中），重新允许挂单加菜，加完需再次收款 + 结账。
 * - 仅 SETTLED 可重开：OPEN 幂等返回；CLOSED（已清台释放桌台）/ABANDONED 不可重开，须新开台；
 * - 同事务写操作日志 TABLE_REOPEN（谁在什么时候把已结账的桌重新打开）；
 * - 与 settle/close/挂单加菜同用会话行锁串行，杜绝「刚清台又重开」的竞态。
 */
export async function reopenTableSession(id: string): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status === "OPEN") return;
    if (session.status !== "SETTLED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，不可重新开台加菜；请为新到顾客重新开台`,
        409,
      );
    }
    await sessionRepo.updateInTx(tx, id, { status: "OPEN", settledAt: null });
    const tableName = (await sessionRepo.tableNameInTx(tx, session.tableId)) ?? session.tableId;
    await recordOperationLogTx(tx, {
      storeId: session.storeId,
      action: "TABLE_REOPEN",
      targetType: "TABLE_SESSION",
      targetId: session.id,
      targetLabel: tableName.slice(0, 120),
      before: { status: "SETTLED" },
      after: { status: "OPEN" },
      reason: "结账后继续加菜，重新开台",
      operatorId: operator.id,
      operatorName: operator.name,
    });
  });

  const detail = await buildDetail(id);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  return detail;
}

/**
 * 清台：SETTLED → CLOSED，重复清台幂等；未结账（OPEN）不可直接清台。
 * 清台后桌台立即释放（占用态由 OPEN/SETTLED 会话派生）。
 */
export async function closeTableSession(id: string): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  const closedAt = await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status === "CLOSED") return null;
    if (session.status !== "SETTLED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，须先结账再清台`,
        409,
      );
    }
    const at = new Date();
    await sessionRepo.updateInTx(tx, id, { status: "CLOSED", closedAt: at });
    return at;
  });

  const detail = await buildDetail(id);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  if (closedAt) {
    await notifyGuestChatSessionClosed(detail.id, detail.storeId, "CLOSED", closedAt);
  }
  return detail;
}

/**
 * 幽灵会话释放：开台超过 30 分钟且没有任何有效（未取消）订单 → ABANDONED 释放桌台。
 * 条件更新（where status='OPEN'），多实例各跑一次幂等无害；有落单的会话不受影响。
 */
export async function abandonIdleTableSessions(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TABLE_SESSION_IDLE_TIMEOUT_MINUTES * 60_000);
  const candidates = await sessionRepo.listIdleOpenIds(cutoff);
  if (candidates.length === 0) return 0;
  const active = new Set(await listSessionIdsWithActiveOrders(candidates));
  const idle = candidates.filter((id) => !active.has(id));
  if (idle.length === 0) return 0;
  const abandoned = await db.transaction((tx) => sessionRepo.abandonByIdsInTx(tx, idle, now));
  for (const row of abandoned) {
    await notifyGuestChatSessionClosed(row.id, row.storeId, "ABANDONED", now);
    notifyConsumerSession(row.id, row.storeId, "ABANDONED");
  }
  if (abandoned.length > 0) {
    pinoLogger.info({ abandoned: abandoned.length }, "idle table sessions abandoned");
  }
  return abandoned.length;
}

/**
 * 标记/撤销桌台菜品已上（App 桌台详情）。
 *
 * 设计要点：
 * - 桌台出餐状态不落库，由订单行 served_at 实时派生：加菜/退菜/取消后自动重算；
 * - 只处理客户端显式提交的 itemIds：并发加菜的新行不在列表里，不会被误标为已上；
 * - 锁会话行，与下单挂桌/并台/清台串行；OPEN / SETTLED 均可操作（结账后仍可能上甜品）；
 * - 提交后通知本店员工端（桌卡/详情刷新）与 KDS（已上菜移除、整桌出齐下屏、撤销重新上屏）。
 */
export async function setTableSessionItemsServed(
  id: string,
  input: SetServedItemsInput,
): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  let affectedOrderIds: string[] = [];
  await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status !== "OPEN" && session.status !== "SETTLED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，不能修改上菜状态`,
        409,
      );
    }
    affectedOrderIds = await setSessionItemsServedInTx(tx, {
      sessionId: id,
      itemIds: input.itemIds,
      served: input.served,
      operatorId: operator.id,
      operatorName: operator.name,
    });
  });

  const detail = await buildDetail(id);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  const affected = new Set(affectedOrderIds);
  for (const order of detail.orders ?? []) {
    if (affected.has(order.id)) pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  }
  return detail;
}

/**
 * 整桌等叫 / 叫起（员工最终决定，订单级记录）。
 * - held=true：未叫起的等叫单保留原 holdAt，其余待做单重新标记等叫；
 * - held=false：所有等叫单写入 calledAt，KDS 从叫起时刻重新计等待；
 * - 仅 OPEN 会话可操作；权限 pos:floor:write（路由层），写操作日志并实时通知 KDS。
 */
export async function setTableSessionKitchenHold(
  id: string,
  input: SetKitchenHoldInput,
): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  let tableName = id;
  let affectedOrders: Array<Pick<Order, "id" | "storeId" | "orderNo" | "status">> = [];
  await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status !== "OPEN") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，不能设置等叫或叫起`,
        409,
      );
    }
    tableName = (await sessionRepo.tableNameInTx(tx, session.tableId)) ?? id;
    const changed = await setSessionKitchenHoldInTx(tx, {
      sessionId: id,
      held: input.held,
      now: new Date(),
    });
    affectedOrders = changed.map((order) => ({
      ...order,
      status: order.status as Order["status"],
    }));
    await recordOperationLogTx(tx, {
      storeId: session.storeId,
      action: "TABLE_KITCHEN_HOLD",
      targetType: "TABLE_SESSION",
      targetId: id,
      targetLabel: tableName.slice(0, 120),
      after: { held: input.held, orderIds: affectedOrders.map((order) => order.id) },
      operatorId: operator.id,
      operatorName: operator.name,
    });
  });

  const detail = await buildDetail(id);
  notifyConsumerSession(detail.id, detail.storeId, detail.status);
  for (const order of affectedOrders) {
    pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  }
  return detail;
}
