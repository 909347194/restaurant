/**
 * cash-shift 业务逻辑：交班记录（渠道汇总 + 长短款）。
 * 口径（D7）：
 * - 渠道汇总 = 时间窗 [startedAt, endedAt) 内已收款订单按支付方式聚合（金额取订单总额，找零取收款找零）；
 * - 应收现金 = 现金渠道收款合计；
 * - 长短款 = 实收现金 - 备用金 - 应收现金（服务端算，严禁以长补短，正数长款/负数短款）；
 * - 顾客自助渠道单列（当前自助点餐未上线，固定返回零值渠道，未来自助单不冒领收银员）。
 */
import {
  CASH_SHIFT_CHANNEL_LABELS,
  CASH_SHIFT_CHANNELS,
  ERROR_CODES,
  PRINT_BIZ_TYPE,
  beijingBizDate,
  beijingDateTime,
  type CashShiftChannel,
  type CashShiftChannelSummary,
  type CashShiftReport,
  type CreateCashShiftInput,
  type ListCashShiftsQuery,
} from "@restaurant/shared";
import { eq, sql } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { pushPendingToStore } from "../../infra/socket/socket.gateway.js";
import { getAuthState } from "../employee/employee.index.js";
import { aggregatePaidOrdersByChannel } from "../order/order.index.js";
import { safeEnqueueBizTaskTx } from "../print/print.index.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { stores } from "../store/store.table.js";
import { cashShiftRepo } from "./cash-shift.repo.js";
import type { CashShiftReportRow } from "./cash-shift.table.js";

/** 允许的收款方式 → 交班渠道（SELF_SERVICE 不由收款方式映射，留给未来自助支付单列） */
const PAYMENT_TO_CHANNEL: Record<string, CashShiftChannel> = {
  CASH: "CASH",
  WECHAT: "WECHAT",
  ALIPAY: "ALIPAY",
  CARD: "CARD",
  OTHER: "OTHER",
};

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

async function currentOperator(): Promise<{ id: string; name: string }> {
  const userId = getContext().userId;
  if (!userId) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别收银员工", 401);
  const state = await getAuthState(userId);
  if (!state) throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "收银员工不存在或已注销", 401);
  return { id: state.authUser.id, name: state.authUser.name };
}

function toCashShiftReport(row: CashShiftReportRow): CashShiftReport {
  return {
    id: row.id,
    storeId: row.storeId,
    cashierId: row.cashierId,
    cashierName: row.cashierName,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt.toISOString(),
    cashExpected: Number(row.cashExpected),
    cashFloat: Number(row.cashFloat),
    cashCounted: Number(row.cashCounted),
    cashDiff: Number(row.cashDiff),
    channelSummary: row.channelSummary ?? [],
    remark: row.remark,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 组装固定顺序、零值补齐的渠道汇总（前端可直接渲染，不因某渠道无单缺行） */
function buildChannelSummary(
  rows: Array<{ method: string | null; count: number; amount: number; changeAmount: number }>,
): CashShiftChannelSummary[] {
  const bucket = new Map<CashShiftChannel, CashShiftChannelSummary>();
  for (const channel of CASH_SHIFT_CHANNELS) {
    bucket.set(channel, { channel, count: 0, amount: 0, changeAmount: 0 });
  }
  for (const row of rows) {
    // 历史无支付方式审计的已收款订单归入「其他」，不编造具体渠道
    const channel: CashShiftChannel = row.method
      ? (PAYMENT_TO_CHANNEL[row.method] ?? "OTHER")
      : "OTHER";
    const current = bucket.get(channel)!;
    current.count += row.count;
    current.amount = money(current.amount + row.amount);
    current.changeAmount = money(current.changeAmount + row.changeAmount);
  }
  return CASH_SHIFT_CHANNELS.map((channel) => bucket.get(channel)!);
}

/** 交班：时间段 + 备用金 + 实收现金（手输）；渠道汇总与长短款服务端算 */
export async function createCashShift(input: CreateCashShiftInput): Promise<CashShiftReport> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();

  const startedAt = new Date(input.startedAt);
  const endedAt = new Date(input.endedAt);
  // 交班是「已发生班次」的盘点：结束时间不能晚于当前时间（留 60 秒容差吸收客户端时钟偏差）
  if (endedAt.getTime() > Date.now() + 60_000) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "交班结束时间不能晚于当前时间", 400);
  }

  const result = await db.transaction(async (tx) => {
    // 同店交班串行化：避免两个收银员同时提交同一时间窗的重叠交班
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.storeId + "|cash-shift"}))`);
    const overlapping = await cashShiftRepo.findOverlappingInTx(tx, input.storeId, startedAt, endedAt);
    if (overlapping) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `该时间段与已有交班记录（${overlapping.startedAt.toISOString()} ~ ${overlapping.endedAt.toISOString()}）重叠，请核对交班时间`,
        409,
      );
    }

    const paidRows = await aggregatePaidOrdersByChannel(input.storeId, startedAt, endedAt);
    const channelSummary = buildChannelSummary(paidRows);
    const cashChannel = channelSummary.find((c) => c.channel === "CASH")!;
    const cashExpected = money(cashChannel.amount);
    const cashFloat = money(input.cashFloat);
    const cashCounted = money(input.cashCounted);
    const cashDiff = money(cashCounted - cashFloat - cashExpected);

    const row = await cashShiftRepo.insertInTx(tx, {
      storeId: input.storeId,
      cashierId: operator.id,
      cashierName: operator.name,
      startedAt,
      endedAt,
      cashExpected: String(cashExpected),
      cashFloat: String(cashFloat),
      cashCounted: String(cashCounted),
      cashDiff: String(cashDiff),
      channelSummary,
      remark: input.remark?.trim() ? input.remark.trim() : null,
    });

    // 业务事件：交班即出交班单（打前台小票机；门店未配置前台设备时自动跳过，不阻断交班）
    const [storeRow] = await tx
      .select({ name: stores.name })
      .from(stores)
      .where(eq(stores.id, input.storeId))
      .limit(1);
    const printTaskNo = await safeEnqueueBizTaskTx(tx, {
      storeId: input.storeId,
      bizType: PRINT_BIZ_TYPE.SHIFT,
      bizNo: `CS-${beijingBizDate(endedAt)}-${row.id.slice(0, 8)}`,
      payload: {
        storeName: storeRow?.name ?? "门店",
        cashierName: operator.name,
        startedAt: beijingDateTime(startedAt),
        endedAt: beijingDateTime(endedAt),
        // 票面只列有单渠道（零值渠道在管理端报表里补齐展示，小票不刷空行）
        channels: channelSummary
          .filter((c) => c.count > 0)
          .map((c) => ({
            name: CASH_SHIFT_CHANNEL_LABELS[c.channel],
            count: c.count,
            amount: c.amount,
          })),
        cashExpected,
        cashFloat,
        cashCounted,
        cashDiff,
        ...(row.remark ? { remark: row.remark } : {}),
      },
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return { row, printTaskNo };
  });

  // 事务已提交 → 有在线打印客户端则实时下发（Best-Effort，失败不影响已成功交班）
  if (result.printTaskNo) await pushPendingToStore(input.storeId);
  return toCashShiftReport(result.row);
}

/** 交班记录列表：门店 + 时间区间（按结束时间过滤，倒序） */
export async function listCashShifts(query: ListCashShiftsQuery): Promise<CashShiftReport[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, query.storeId);
  const rows = await cashShiftRepo.list(
    query.storeId,
    query.from ? new Date(query.from) : undefined,
    query.to ? new Date(query.to) : undefined,
  );
  return rows.map(toCashShiftReport);
}

/** 交班记录详情（财务/管理端核对与补打查证） */
export async function getCashShift(id: string): Promise<CashShiftReport> {
  const row = await cashShiftRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "交班记录不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, row.storeId);
  return toCashShiftReport(row);
}
