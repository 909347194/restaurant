/**
 * 售后调整业务逻辑：资金调整事件，不改订单主状态机。
 * 设计见 docs/design/2026-12-19-订单售后与净额报表设计.md。
 */
import {
  ERROR_CODES,
  PERMISSIONS,
  PRINT_BIZ_TYPE,
  beijingBizDate,
  beijingDateTime,
  type CreateOrderAdjustmentInput,
  type DailyAdjustmentSummary,
  type ListOrderAdjustmentsQuery,
  type OrderAdjustment,
} from "@restaurant/shared";
import { eq } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import { emitToConsumerSession, pushPendingToStore } from "../../infra/socket/socket.gateway.js";
import { SOCKET_EVENTS } from "@restaurant/shared";
import { employeeRepo } from "../employee/employee.repo.js";
import { verifyFundReview } from "../employee/employee.service.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { safeEnqueueBizTaskTx } from "../print/print.index.js";
import { restockForAdjustmentTx, type StockMutationLine, type StockTx } from "../stock/stock.index.js";
import { assertDayWritable } from "../settlement/settlement.guard.js";
import { assertPermission, assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { stores } from "../store/store.table.js";
import { orders } from "./order.table.js";
import { toOrderAdjustment } from "./order-adjustment.mapper.js";
import { adjustmentRepo } from "./order-adjustment.repo.js";
import type { NewOrderAdjustmentItemRow } from "./order-adjustment.table.js";

/** 允许售后的订单状态：未收款与取消单不允许。 */
const ADJUSTABLE_ORDER_STATUSES = new Set(["PAID", "PREPARING", "COMPLETED"]);

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * 按售后类型收口功能权限（route 层只做「能否进售后通道」的粗门槛，这里是资金级细门槛）。
 * - 退款 / 免单：POS_REFUND_WRITE（门店资金线）或 ORDER_ADJUST_WRITE（管理端超管线，2026-12-21 财务已收口）；
 * - 退菜：POS_VOID_WRITE 或 ORDER_ADJUST_WRITE；
 * 普通折扣不动，仍由 route 的收银/财务门槛控制。
 */
function assertAdjustmentPermission(type: "REFUND" | "RETURN_ITEM" | "DISCOUNT", isComp: boolean): void {
  if (type === "REFUND" || isComp) {
    assertPermission(
      "无退款/免单权限，请用店长账号或申请经理复核",
      PERMISSIONS.POS_REFUND_WRITE,
      PERMISSIONS.ORDER_ADJUST_WRITE,
    );
  } else if (type === "RETURN_ITEM") {
    assertPermission(
      "无退菜权限",
      PERMISSIONS.POS_VOID_WRITE,
      PERMISSIONS.ORDER_ADJUST_WRITE,
    );
  }
}

/**
 * 登记售后调整。
 * - 超管由路由 PAGE_ACCESS 控制；这里仍校验门店数据范围；
 * - 订单行加锁后校验累计金额与退菜数量，避免并发超额退款。
 */
export async function createOrderAdjustment(
  input: CreateOrderAdjustmentInput,
): Promise<OrderAdjustment> {
  const scope = await resolveStoreScope();
  const ctx = getContext();
  if (!ctx.userId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别操作人", 401);
  }
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "操作人不存在", 404);
  }

  const result = await db.transaction(async (tx) => {
    const order = await adjustmentRepo.lockOrderInTx(tx, input.orderId);
    if (!order) {
      throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    }
    assertStoreInScope(scope, order.storeId);
    // 日结闸门：该店当日已 LOCKED 则拒绝售后登记
    await assertDayWritable(order.storeId, tx);
    if (!ADJUSTABLE_ORDER_STATUSES.has(order.status)) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${order.status}」不允许售后调整`,
        409,
      );
    }

    let amount = 0;
    const itemRows: NewOrderAdjustmentItemRow[] = [];
    /** 退菜行对应的库存冲回量（与收款扣减同一计价口径），事务内随售后一起落库 */
    const restockLines: StockMutationLine[] = [];

    if (input.type === "RETURN_ITEM") {
      const items = input.items ?? [];
      const itemIds = items.map((i) => i.orderItemId);
      if (new Set(itemIds).size !== itemIds.length) {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "同一订单行不可重复退菜", 400);
      }

      const orderItemRows = await adjustmentRepo.listOrderItemsInTx(tx, order.id, itemIds);
      const byId = new Map(orderItemRows.map((row) => [row.id, row]));
      const returnedQuantities = await adjustmentRepo.sumReturnedQuantityInTx(tx, itemIds);
      const returnedAmounts = await adjustmentRepo.sumReturnedAmountInTx(tx, itemIds);

      for (const item of items) {
        const orderItem = byId.get(item.orderItemId);
        if (!orderItem) {
          throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "退菜订单行不存在", 400);
        }
        // 未收款划菜（voidedQuantity/voidedAmount）已退掉的部分不可再退：
        // 可退数量 = 原数量 - 划菜数量 - 已售后退数量；可退金额 = 行快照金额 - 划菜金额。
        const effectiveQuantity = orderItem.quantity - orderItem.voidedQuantity;
        const effectiveAmount = money(Number(orderItem.lineAmount) - Number(orderItem.voidedAmount));
        const already = returnedQuantities.get(item.orderItemId) ?? 0;
        const returnable = effectiveQuantity - already;
        if (returnable <= 0 || item.quantity > returnable) {
          throw new BusinessError(
            ERROR_CODES.CONFLICT,
            `订单行「${orderItem.goodsName}」可退数量不足（剩余可退 ${Math.max(0, returnable)} 份）`,
            409,
          );
        }
        // 退完剩余全部数量时取「有效金额 - 已退金额」，避免分次按比例折算的尾差
        const itemAmount =
          item.quantity === returnable
            ? money(effectiveAmount - (returnedAmounts.get(item.orderItemId) ?? 0))
            : money((effectiveAmount * item.quantity) / effectiveQuantity);
        amount = money(amount + itemAmount);
        if (orderItem.goodsId) {
          const restored =
            orderItem.pricingType === "WEIGHTED" && orderItem.weight
              ? (Number(orderItem.weight) * item.quantity) / orderItem.quantity
              : item.quantity;
          restockLines.push({ goodsId: orderItem.goodsId, quantity: restored });
        }
        itemRows.push({
          adjustmentId: "", // 调整单写完后回填
          orderItemId: orderItem.id,
          lineNo: orderItem.lineNo,
          goodsName: orderItem.goodsName,
          quantity: item.quantity,
          amount: String(itemAmount),
        });
      }
    } else {
      amount = money(input.amount ?? 0);
      if (amount <= 0) {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "调整金额须大于 0", 400);
      }
    }

    // 累计上限按「已收金额」：已收款订单 totalAmount 为收款时原值（未收款划菜已在下单阶段减掉应收），
    // 故所有 adjustments（退款/退菜/折扣）累计不得超过 totalAmount。
    const existing = await adjustmentRepo.sumAmountByOrderIdInTx(tx, order.id);
    if (money(existing + amount) > Number(order.totalAmount)) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `累计售后金额不能超过订单实收 ${money(Number(order.totalAmount)).toFixed(2)} 元`,
        409,
      );
    }

    // 免单 = 折扣覆盖整单实收（与下方操作日志口径一致）。
    const isComp = input.type === "DISCOUNT" && money(existing + amount) === money(Number(order.totalAmount));
    const fundOperation = input.type === "REFUND" || isComp;

    // 资金级细门槛：退款/免单要 POS_REFUND_WRITE，退菜要 POS_VOID_WRITE（管理端 ORDER_ADJUST_WRITE 通用放行）
    assertAdjustmentPermission(input.type, isComp);

    // 复核范围：门店角色（无 ORDER_ADJUST_WRITE 管理通道）做退款/免单/售后退菜均强制双人 PIN。
    // 管理端超管走 ORDER_ADJUST_WRITE 账务通道——职责分离，不强制 PIN，但仍写操作日志（超管单人）留痕。
    const isManagementChannel = Boolean(getContext().permissions?.has(PERMISSIONS.ORDER_ADJUST_WRITE));
    const needsReview = (fundOperation || input.type === "RETURN_ITEM") && !isManagementChannel;

    // 双人复核：复核人工号 + 本人 PIN，校验资格与双人原则；防止吃后退/员工自批
    let approver: { approverId: string; approverName: string } | null = null;
    const actionLabel = input.type === "RETURN_ITEM" ? "售后退菜" : isComp ? "免单" : "退款";
    if (needsReview) {
      if (!input.approver) {
        throw new BusinessError(
          ERROR_CODES.FORBIDDEN,
          `${actionLabel}须由经理输入复核 PIN 后方可提交`,
          403,
        );
      }
      approver = await verifyFundReview(input.approver.employeeNo, input.approver.pin, operator.id);
    }

    const row = await adjustmentRepo.insertInTx(tx, {
      orderId: order.id,
      storeId: order.storeId,
      type: input.type,
      amount: String(amount),
      reason: input.reason,
      operatorId: operator.id,
      operatorName: operator.name,
      approverId: approver?.approverId ?? null,
      approverName: approver?.approverName ?? null,
    });

    // 操作日志：免单 / 退款 / 退菜均留痕；门店角色均记双人（操作人 + 复核人）。
    // 部分折扣不写操作日志（已由 order_adjustments 自身登记，避免噪音）。
    const logAction = isComp ? "COMP" : input.type === "REFUND" ? "REFUND" : input.type === "RETURN_ITEM" ? "RETURN_ITEM" : null;
    if (logAction) {
      await recordOperationLogTx(tx, {
        storeId: order.storeId,
        action: logAction,
        targetType: "ORDER",
        targetId: order.id,
        targetLabel: order.orderNo,
        before: { totalAmount: money(Number(order.totalAmount)) },
        after: { adjustmentType: input.type, amount, netAmount: money(Number(order.totalAmount) - (existing + amount)) },
        reason: input.reason,
        operatorId: operator.id,
        operatorName: operator.name,
        approverId: approver?.approverId ?? null,
        approverName: approver?.approverName ?? null,
      });
    }
    const persistedItems = await adjustmentRepo.insertItemsInTx(
      tx,
      itemRows.map((item) => ({ ...item, adjustmentId: row.id })),
    );

    // 售后退菜业务事件：同事务内冲回库存，失败只回滚这一段、不回滚已登记的售后。
    // 与收款扣减同理包 savepoint：库级错误会让外层事务 aborted，后面的退款单与 COMMIT 一起失效。
    if (restockLines.length > 0) {
      // 同收款：catch 写在嵌套事务外侧，drizzle 才会 ROLLBACK TO SAVEPOINT 释放 aborted 状态
      try {
        await tx.transaction(async (sp) => {
          await restockForAdjustmentTx(sp as unknown as StockTx, {
            storeId: order.storeId,
            refId: row.id,
            operatorId: operator.id,
            operatorName: operator.name,
            lines: restockLines,
          });
        });
      } catch (err) {
        pinoLogger.warn({ err, adjustmentId: row.id }, "stock restock event failed; adjustment kept");
      }
    }

    // 业务事件：登记退款即出退款单（打前台机；门店未配置前台设备时自动跳过，不阻断售后）。
    // 门店凭纸面凭证对齐长短款；日结锁定已被 assertDayWritable 拦截，不会产生锁定后的退款单。
    const [storeRow] = await tx
      .select({ name: stores.name })
      .from(stores)
      .where(eq(stores.id, order.storeId))
      .limit(1);
    const printTaskNo = await safeEnqueueBizTaskTx(tx, {
      storeId: order.storeId,
      bizType: PRINT_BIZ_TYPE.REFUND,
      bizNo: `RF-${beijingBizDate()}-${row.id.slice(0, 8)}`,
      payload: {
        storeName: storeRow?.name ?? "门店",
        orderNo: `RF-${beijingBizDate()}-${row.id.slice(0, 8)}`,
        originOrderNo: order.orderNo,
        tableNo: order.tableNo,
        refundAmount: amount,
        reason: input.reason,
        operatorName: operator.name,
        approverName: approver?.approverName ?? null,
        refundedAt: beijingDateTime(new Date()),
      },
      operatorId: operator.id,
      operatorName: operator.name,
    });
    return { row, persistedItems, printTaskNo, storeId: order.storeId };
  });

  // 事务已提交 → 有在线打印客户端则实时下发（Best-Effort，失败不影响已登记售后）
  if (result.printTaskNo) await pushPendingToStore(result.storeId);
  try {
    const [orderRow] = await db
      .select({ tableSessionId: orders.tableSessionId, orderNo: orders.orderNo, status: orders.status })
      .from(orders)
      .where(eq(orders.id, result.row.orderId))
      .limit(1);
    if (orderRow?.tableSessionId) {
      emitToConsumerSession(orderRow.tableSessionId, SOCKET_EVENTS.CONSUMER_ORDER_UPDATED, {
        storeId: result.storeId,
        sessionId: orderRow.tableSessionId,
        orderId: result.row.orderId,
        orderNo: orderRow.orderNo,
        status: orderRow.status as "PAID" | "PREPARING" | "COMPLETED",
      });
    }
  } catch {
    // 推送 Best-Effort
  }
  return toOrderAdjustment(result.row, result.persistedItems);
}

/** 售后调整列表（数据范围内）。 */
export async function listOrderAdjustments(
  query: ListOrderAdjustmentsQuery,
): Promise<{ list: OrderAdjustment[]; total: number }> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const { rows, total } = await adjustmentRepo.list(query, storeIds);
  const itemMap = await adjustmentRepo.listItemsByAdjustmentIds(rows.map((row) => row.id));
  return {
    list: rows.map((row) => toOrderAdjustment(row, itemMap.get(row.id))),
    total,
  };
}

/**
 * 当班资金汇总：指定门店当日（北京自然日）售后累计，供收银台预警。
 * 受数据范围约束——门店线只能看自己 scope 内的门店，超管可看全店（财务只读报表不进本通道）。
 */
export async function getDailyAdjustmentSummary(storeId: string): Promise<DailyAdjustmentSummary> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const date = beijingBizDate();
  const start = new Date(`${date}T00:00:00.000+08:00`);
  const endExclusive = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const agg = await adjustmentRepo.aggregateTodaySummary(storeId, start, endExclusive);
  return {
    storeId,
    date,
    refundAmount: money(agg.refundAmount),
    discountAmount: money(agg.discountAmount),
    totalAmount: money(agg.totalAmount),
    adjustmentCount: agg.adjustmentCount,
    refundCount: agg.refundCount,
    compCount: agg.compCount,
  };
}
