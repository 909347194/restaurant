/**
 * settlement 业务逻辑：日结单列表/详情 + 锁定/反结 + 审计。
 *
 * 边界（用户拍板）：开班/结班/交接归 desktop 店内端；本模块只做店外锁定/反结与审计，
 * 不产生收银动作。写入拦截由 settlement.guard 在收款/售后事务内完成。
 *
 * 锁定幂等：同一 (storeId, bizDate) 重复锁定返回当前状态，不重复写审计。
 * 反结：仅 LOCKED 可操作，原因必填，记录操作人与原因。
 * 当日汇总复用 report 的 getFundsDaily 口径，不在此处另算金额。
 */
import {
  ERROR_CODES,
  SETTLEMENT_ACTION,
  SETTLEMENT_STATUS,
  SOCKET_EVENTS,
  beijingBizDate,
  type ListSettlementsQuery,
  type LockSettlementInput,
  type Settlement,
  type SettlementEvent,
  type SettlementLockChangedEventPayload,
  type SettlementSummary,
  type TodaySettlementLock,
  type UnlockSettlementInput,
} from "@restaurant/shared";
import { and, eq } from "drizzle-orm";
import { currentWriteSource } from "../../core/auth/token-source.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { emitToStore } from "../../infra/socket/socket.gateway.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { getFundsDaily } from "../report/report.service.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { lockSettlementDay } from "./settlement.guard.js";
import { settlementRepo } from "./settlement.repo.js";
import {
  settlementEvents,
  dailySettlements,
  type DailySettlementRow,
  type SettlementEventRow,
} from "./settlement.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toEvent(row: SettlementEventRow): SettlementEvent {
  return {
    id: row.id,
    action: row.action as SettlementEvent["action"],
    reason: row.reason,
    actorId: row.actorId,
    actorName: row.actorName,
    source: row.source as SettlementEvent["source"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toSettlement(
  row: DailySettlementRow,
  extra?: { storeName?: string; events?: SettlementEvent[]; summary?: SettlementSummary },
): Settlement {
  return {
    id: row.id,
    storeId: row.storeId,
    ...(extra?.storeName !== undefined ? { storeName: extra.storeName } : {}),
    bizDate: row.bizDate,
    status: row.status as Settlement["status"],
    lockedAt: iso(row.lockedAt),
    lockedBy: row.lockedBy,
    lockedByName: row.lockedByName,
    unlockedAt: iso(row.unlockedAt),
    unlockedBy: row.unlockedBy,
    unlockedByName: row.unlockedByName,
    unlockReason: row.unlockReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(extra?.events !== undefined ? { events: extra.events } : {}),
    ...(extra?.summary !== undefined ? { summary: extra.summary } : {}),
  };
}

/** 当前操作人姓名快照（写审计），仅 HTTP 入口调用（ALS 上下文存在）。 */
async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "未登录", 401);
  }
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "操作人不存在", 401);
  }
  return { id: operator.id, name: operator.name };
}

/** 锁定状态变化后向本店员工 Room 广播（不含金额/审计）。事务提交后调用，避免回滚后误报。 */
function broadcastLockChanged(row: DailySettlementRow): void {
  const payload: SettlementLockChangedEventPayload = {
    storeId: row.storeId,
    bizDate: row.bizDate,
    status: row.status as SettlementLockChangedEventPayload["status"],
    lockedAt: iso(row.lockedAt),
    lockedByName: row.lockedByName,
    unlockedByName: row.status === SETTLEMENT_STATUS.OPEN ? row.unlockedByName : null,
    at: new Date().toISOString(),
  };
  emitToStore(row.storeId, SOCKET_EVENTS.SETTLEMENT_LOCK_CHANGED, payload);
}

// ---------- 查询 ----------

/**
 * 前厅最小只读状态：仅返回本店今日（北京自然日）是否锁定与锁定人摘要。
 * 普通收银员没有 settlement:read，不能复用列表/详情接口（那些含金额与审计）；
 * 门店范围由 assertStoreInScope 强制校验，不会跨店泄露。
 */
export async function getTodayLock(storeId: string): Promise<TodaySettlementLock> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const bizDate = beijingBizDate();
  const row = await settlementRepo.findByStoreDate(storeId, bizDate);
  const locked = row?.status === SETTLEMENT_STATUS.LOCKED;
  return {
    storeId,
    bizDate,
    locked,
    lockedAt: locked ? iso(row!.lockedAt) : null,
    lockedByName: locked ? row!.lockedByName : null,
  };
}

export async function listSettlements(
  query: ListSettlementsQuery,
): Promise<{ list: Settlement[]; total: number }> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  const { rows, total } = await settlementRepo.list(scope.storeIds, query);
  return {
    list: rows.map((r) => toSettlement(r.settlement, { storeName: r.storeName })),
    total,
  };
}

export async function getSettlement(id: string): Promise<Settlement> {
  const scope = await resolveStoreScope();
  const row = await settlementRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "日结单不存在", 404);
  assertStoreInScope(scope, row.storeId);

  const events = (await settlementRepo.listEvents(id)).map(toEvent);
  // 当日汇总：复用资金日报口径（同一北京自然日 + 单店），避免两套金额算法漂移。
  const daily = await getFundsDaily({
    startDate: row.bizDate,
    endDate: row.bizDate,
    storeId: row.storeId,
  });
  return toSettlement(row, { events, summary: daily.summary });
}

// ---------- 锁定 ----------

/**
 * 锁定某店某北京自然日。幂等：已 LOCKED 直接返回当前单（含审计）。
 * 若 OPEN 行已存在（曾反结）则复用该行重新锁定，保留审计链。
 */
export async function lockSettlement(input: LockSettlementInput): Promise<Settlement> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();

  const result = await db.transaction(async (tx: DbTx) => {
    // 与收款/售后守卫取同一把 (门店, 业务日) advisory lock，杜绝并发锁定时收款插队
    await lockSettlementDay(tx, input.storeId, input.bizDate);
    const [current] = await tx
      .select()
      .from(dailySettlements)
      .where(
        and(
          eq(dailySettlements.storeId, input.storeId),
          eq(dailySettlements.bizDate, input.bizDate),
        ),
      )
      .limit(1);

    // 幂等：已锁定直接返回，不重复写审计、不重复广播
    if (current?.status === SETTLEMENT_STATUS.LOCKED) {
      return { settlement: toSettlement(current), row: current, broadcast: false };
    }

    let row: DailySettlementRow;
    if (current) {
      const [updated] = await tx
        .update(dailySettlements)
        .set({
          status: SETTLEMENT_STATUS.LOCKED,
          lockedAt: new Date(),
          lockedBy: operator.id,
          lockedByName: operator.name,
          unlockReason: null,
          unlockedAt: null,
          unlockedBy: null,
          unlockedByName: null,
          updatedAt: new Date(),
        })
        .where(eq(dailySettlements.id, current.id))
        .returning();
      row = updated!;
    } else {
      const [created] = await tx
        .insert(dailySettlements)
        .values({
          storeId: input.storeId,
          bizDate: input.bizDate,
          status: SETTLEMENT_STATUS.LOCKED,
          lockedAt: new Date(),
          lockedBy: operator.id,
          lockedByName: operator.name,
        })
        .returning();
      row = created!;
    }

    await tx.insert(settlementEvents).values({
      settlementId: row.id,
      action: SETTLEMENT_ACTION.LOCK,
      reason: input.note ?? null,
      actorId: operator.id,
      actorName: operator.name,
      // 来源端：桌面店长工作台 = desktop-workbench，网页总部/财务兜底 = web（同表留痕，按来源端可查）
      source: currentWriteSource(),
    });
    return { settlement: toSettlement(row), row, broadcast: true };
  });
  if (result.broadcast) broadcastLockChanged(result.row);
  return result.settlement;
}

// ---------- 反结 ----------

/** 反结：仅 LOCKED 可操作；原因必填（schema 已校验）；写审计。 */
export async function unlockSettlement(
  id: string,
  input: UnlockSettlementInput,
): Promise<Settlement> {
  const scope = await resolveStoreScope();
  const operator = await currentOperator();
  const outside = await settlementRepo.findById(id);
  if (!outside) throw new BusinessError(ERROR_CODES.NOT_FOUND, "日结单不存在", 404);
  assertStoreInScope(scope, outside.storeId);

  const updated = await db.transaction(async (tx: DbTx) => {
    // 状态检查与反结在同一事务 + 同一 advisory lock 内，杜绝并发重复反结 / 与收款交错
    await lockSettlementDay(tx, outside.storeId, outside.bizDate);
    const [current] = await tx
      .select()
      .from(dailySettlements)
      .where(eq(dailySettlements.id, id))
      .limit(1);
    if (!current) throw new BusinessError(ERROR_CODES.NOT_FOUND, "日结单不存在", 404);
    if (current.status !== SETTLEMENT_STATUS.LOCKED) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "仅已锁定的日结单可反结", 409);
    }
    const [updated] = await tx
      .update(dailySettlements)
      .set({
        status: SETTLEMENT_STATUS.OPEN,
        unlockedAt: new Date(),
        unlockedBy: operator.id,
        unlockedByName: operator.name,
        unlockReason: input.reason,
        updatedAt: new Date(),
      })
      .where(eq(dailySettlements.id, id))
      .returning();
    await tx.insert(settlementEvents).values({
      settlementId: id,
      action: SETTLEMENT_ACTION.UNLOCK,
      reason: input.reason,
      actorId: operator.id,
      actorName: operator.name,
      source: currentWriteSource(),
    });
    return updated!;
  });
  broadcastLockChanged(updated);
  return toSettlement(updated);
}
