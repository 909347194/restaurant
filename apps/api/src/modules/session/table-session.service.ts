/**
 * session 业务逻辑：开台 / 换桌 / 并台 / 结账 / 清台 / 列表详情 / 幽灵会话释放。
 * 状态机：OPEN（用餐中）→ SETTLED（待清台）→ CLOSED（已清台）；超时未落单 → ABANDONED。
 * 权限：写操作按 POS_ACCESS（路由层 requirePermission）+ store.scope 数据范围双闸；
 *       金额/订单聚合由 order 模块统一口径（跨模块经 order.index 门面）。
 */
import {
  ERROR_CODES,
  SELF_SERVICE_NAME,
  TABLE_SESSION_IDLE_TIMEOUT_MINUTES,
  TABLE_SESSION_STATUS_LABELS,
  type CreateTableSessionInput,
  type ListTableSessionsQuery,
  type MergeTableSessionInput,
  type TableSession,
  type TableSessionStatus,
  type UpdateTableSessionInput,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.index.js";
import {
  aggregateOrdersBySessions,
  countUnpaidOrdersInTx,
  emptySessionAggregate,
  listOrdersBySession,
  listSessionIdsWithActiveOrders,
  moveOrdersToSessionInTx,
} from "../order/order.index.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { signTableQr, verifyTableQr } from "./qr-token.js";
import type { TableQrCode, QrOpenTableSessionResult } from "@restaurant/shared";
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

  let sessionId = "";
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
  return buildDetail(sessionId);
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
    if (input.partySize !== undefined) patch.partySize = input.partySize;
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
    }

    if (Object.keys(patch).length > 0) {
      await sessionRepo.updateInTx(tx, id, patch);
    }
  });

  return buildDetail(id);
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
    await sessionRepo.updateInTx(tx, source.id, {
      status: "CLOSED",
      closedAt: new Date(),
      // 备注列宽 200：拼接后截断，保留并台痕迹供对账追溯
      remark: mergedRemark.slice(0, 200),
    });
  });

  return buildDetail(input.targetSessionId);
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
  });

  return buildDetail(id);
}

/**
 * 清台：SETTLED → CLOSED，重复清台幂等；未结账（OPEN）不可直接清台。
 * 清台后桌台立即释放（占用态由 OPEN/SETTLED 会话派生）。
 */
export async function closeTableSession(id: string): Promise<TableSession> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  await db.transaction(async (tx) => {
    const session = await sessionRepo.lockByIdInTx(tx, id);
    if (!session) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
    assertStoreInScope(scope, session.storeId);
    if (session.status === "CLOSED") return;
    if (session.status !== "SETTLED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `会话当前${statusLabel(session.status)}，须先结账再清台`,
        409,
      );
    }
    await sessionRepo.updateInTx(tx, id, { status: "CLOSED", closedAt: new Date() });
  });

  return buildDetail(id);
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
  if (abandoned > 0) {
    pinoLogger.info({ abandoned }, "idle table sessions abandoned");
  }
  return abandoned;
}


// ---------- 扫码开台（D11，P3）：桌码签名发放 + 验签开台 ----------

/**
 * 发放某桌的签名桌码（管理端桌台页「打印桌码」入口）。
 * 签名 = HMAC(QR_TOKEN_SECRET, storeId:tableId)；桌码被篡改（换店/换桌）后验签必失败。
 * 数据范围：先校验门店在范围内；桌台须存在且归属该店。
 */
export async function issueTableQrCode(storeId: string, tableId: string): Promise<TableQrCode> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const table = await sessionRepo.findTableById(tableId);
  if (!table || table.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在", 404);
  }
  const signature = signTableQr(storeId, tableId);
  const scanPath = `/scan?storeId=${storeId}&tableId=${tableId}&sig=${signature}`;
  return {
    storeId,
    tableId,
    tableName: table.name,
    signature,
    scanPath,
    // 顾客端扫码入口尚未上线：qrContent 先用同样的相对路径作为占位内容，
    // 前端可据此生成二维码；域名由部署环境自行拼接（浏览器 location.origin 或门店配置的顾客端地址）。
    qrContent: scanPath,
    issuedAt: new Date().toISOString(),
  };
}

/**
 * 扫码开台：验签（失败 403）→ 锁桌台行 → 有占用会话则直接返回既有会话（created=false），
 * 否则自动开台（source=QR，openedBy 为空，openedByName 记「顾客自助」）返回 created=true。
 *
 * 并发语义：扫码与服务员开台同桌相撞时，后者拿到 409；扫码侧按 D11 是「自动进入已有会话」，
 * 不是错误——用锁桌台行 + findActiveByTableInTx 在事务内判定，杜绝检查与插入之间的竞态。
 * 必须带登录态调用：一期顾客端（小程序）未上线，此接口由员工/桌面端代顾客扫码时消费；
 * 二期接顾客身份时仍走同一验签逻辑（QR 来源、openedBy 为空）。
 */
export async function qrOpenTableSession(input: {
  storeId: string;
  tableId: string;
  signature: string;
  partySize?: number;
}): Promise<QrOpenTableSessionResult> {
  if (!verifyTableQr(input.storeId, input.tableId, input.signature)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "桌码签名无效或已被篡改，请重新扫码", 403);
  }
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();

  let resultSession: { sessionId: string; created: boolean };
  try {
    resultSession = await db.transaction(async (tx) => {
      const table = await sessionRepo.lockTableInTx(tx, input.tableId);
      if (!table) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在", 404);
      if (table.storeId !== input.storeId) {
        throw new BusinessError(ERROR_CODES.FORBIDDEN, "桌码与桌台不符", 403);
      }
      if (table.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.CONFLICT, `桌台「${table.name}」已停用，不可开台`, 409);
      }
      const occupied = await sessionRepo.findActiveByTableInTx(tx, table.id);
      if (occupied) {
        // 同桌已有占用会话：扫码场景不是错误，直接进入该会话（D11）
        return { sessionId: occupied.id, created: false };
      }
      const row = await sessionRepo.insertInTx(tx, {
        storeId: table.storeId,
        tableId: table.id,
        status: "OPEN",
        partySize: input.partySize ?? 1,
        openedBy: operator.id,
        // 扫码来源的展示署名：顾客自助（一期由员工代扫码，仍按扫码语义记 SELF_SERVICE_NAME）
        openedByName: SELF_SERVICE_NAME,
        source: "QR",
        remark: null,
      });
      return { sessionId: row.id, created: true };
    });
  } catch (err) {
    // 同桌并发：门店内另一路刚插入同张桌的占用会话 → 部分唯一索引冲突，重新读既有会话返回
    if (isUniqueViolation(err)) {
      const active = await sessionRepo.findActiveByTable(input.tableId);
      if (active) return { session: await buildDetail(active.id), created: false };
      throw new BusinessError(ERROR_CODES.CONFLICT, "该桌台已有进行中的会话，请刷新后重试", 409);
    }
    throw err;
  }

  return { session: await buildDetail(resultSession.sessionId), created: resultSession.created };
}
