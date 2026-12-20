/**
 * 桌码签发与验签开台（D11 P3）：
 * - 签发：HMAC-SHA256(QR_TOKEN_SECRET, `${storeId}:${tableId}`) → 扫码路径，管理端桌台页写入二维码；
 * - 验签开台：timingSafeEqual 比对签名，失败 403；同桌已有 OPEN 会话直接进入（created=false），
 *   SETTLED（待清台）不可进入新会话，409 提示先清台；无会话则开台（source=QR）。
 * 权限：签发走桌台档案配置门槛（PAGE_ACCESS.diningTables）；开台与收银台开台同 POS_ACCESS.floor。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  ERROR_CODES,
  SELF_SERVICE_NAME,
  buildTableQrScanPath,
  type QrOpenTableSessionInput,
  type QrOpenTableSessionResult,
  type TableSession,
} from "@restaurant/shared";
import { env } from "../../core/config/env.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { getAuthState } from "../employee/employee.index.js";
import {
  aggregateOrdersBySessions,
  emptySessionAggregate,
} from "../order/order.index.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { toTableSession } from "./table-session.mapper.js";
import { sessionRepo } from "./table-session.repo.js";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** 桌码签名：HMAC-SHA256 hex（同一密钥下同一桌恒定，无需过期时间——桌码本身不授权任何资金操作） */
function signTableQr(storeId: string, tableId: string): string {
  return createHmac("sha256", env.QR_TOKEN_SECRET).update(`${storeId}:${tableId}`).digest("hex");
}

export function verifyTableQrSignature(storeId: string, tableId: string, signature: string): void {
  const expected = Buffer.from(signTableQr(storeId, tableId), "hex");
  const actual = Buffer.from(signature, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "桌码无效，请重新扫码", 403);
  }
}

/**
 * 签发桌码：校验桌台存在且属于该门店后返回签名与扫码路径。
 * 停用桌也可签发（档案还在），但验签开台时会因停用被拒——签发不阻断。
 */
export async function issueTableQr(storeId: string, tableId: string): Promise<{
  storeId: string;
  tableId: string;
  signature: string;
  scanPath: string;
  scanUrl: string;
}> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const table = await sessionRepo.findTableById(tableId);
  if (!table || table.storeId !== storeId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在或不属于该门店", 404);
  }
  const signature = signTableQr(storeId, tableId);
  const scanPath = buildTableQrScanPath(storeId, tableId, signature);
  const base = env.CONSUMER_APP_BASE_URL.replace(/\/+$/, "");
  return { storeId, tableId, signature, scanPath, scanUrl: `${base}${scanPath}` };
}

/** 当前操作人（收银台员工扫码开台）；无登录身份（顾客端预留）署名「顾客自助」 */
async function qrOperator(): Promise<{ id: string | null; name: string }> {
  const userId = getContext().userId;
  if (!userId) return { id: null, name: SELF_SERVICE_NAME };
  const state = await getAuthState(userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  return { id: state.authUser.id, name: state.authUser.name };
}

async function buildDetail(id: string): Promise<TableSession> {
  const row = await sessionRepo.findWithTable(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台会话不存在", 404);
  // 直接进入既有会话时也要带真实订单聚合（金额/未收数），不能返回空口径误导收银
  const aggregates = await aggregateOrdersBySessions([id]);
  return toTableSession({
    ...row,
    aggregate: aggregates.get(id) ?? emptySessionAggregate(),
  });
}

/**
 * 验签开台：签名合法 → 桌台启用校验 → 已有 OPEN 会话直接进入（created=false），
 * 否则开台（source=QR）。并发扫码同桌由部分唯一索引兜底，撞唯一键时改读既有会话。
 */
export async function openTableSessionByQr(
  input: QrOpenTableSessionInput,
): Promise<QrOpenTableSessionResult> {
  verifyTableQrSignature(input.storeId, input.tableId, input.signature);

  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);
  const operator = await qrOperator();

  const existing = await sessionRepo.findActiveByTable(input.tableId);
  if (existing) {
    if (existing.status === "SETTLED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        "该桌正在待清台，请先完成结账清台后再开台",
        409,
      );
    }
    return { session: await buildDetail(existing.id), created: false };
  }

  let txResult: { existingId: string; createdId: string };
  try {
    txResult = await db.transaction(async (tx) => {
      const table = await sessionRepo.lockTableInTx(tx, input.tableId);
      if (!table || table.storeId !== input.storeId) {
        throw new BusinessError(ERROR_CODES.NOT_FOUND, "桌台不存在或不属于该门店", 404);
      }
      if (table.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.CONFLICT, `桌台「${table.name}」已停用，不可开台`, 409);
      }
      // 行锁后再查一次占用：并发扫码/收银台开台的输家走唯一键兜底
      const occupied = await sessionRepo.findActiveByTableInTx(tx, table.id);
      if (occupied) {
        if (occupied.status === "SETTLED") {
          throw new BusinessError(
            ERROR_CODES.CONFLICT,
            "该桌正在待清台，请先完成结账清台后再开台",
            409,
          );
        }
        return { existingId: occupied.id, createdId: "" };
      }
      const row = await sessionRepo.insertInTx(tx, {
        storeId: table.storeId,
        tableId: table.id,
        status: "OPEN",
        partySize: input.partySize ?? 1,
        openedBy: operator.id,
        openedByName: operator.name,
        source: "QR",
        remark: null,
      });
      return { existingId: "", createdId: row.id };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // 并发输家：同桌会话已被别人建好，读出来直接进入
      const winner = await sessionRepo.findActiveByTable(input.tableId);
      if (winner) return { session: await buildDetail(winner.id), created: false };
    }
    throw err;
  }

  if (txResult.existingId) {
    return { session: await buildDetail(txResult.existingId), created: false };
  }
  return { session: await buildDetail(txResult.createdId), created: true };
}
