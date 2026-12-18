/**
 * order 业务逻辑：事务编排在此，不感知 HTTP，可被 HTTP / Agent 工具 / worker 三种入口共用。
 * 一期边界见 docs/design/2026-12-19-订单最小闭环设计.md。
 */
import {
  ERROR_CODES,
  ORDER_STATUS_TRANSITIONS,
  type CreateOrderInput,
  type ListOrdersQuery,
  type Order,
  type OrderItem,
  type OrderStatus,
  type UpdateOrderStatusInput,
} from "@restaurant/shared";
import { eq, gte, inArray, sql } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { goods, storeGoods } from "../store/store.table.js";
import { orderRepo } from "./order.repo.js";
import { orders, type NewOrderItemRow, type OrderItemRow, type OrderRow } from "./order.table.js";

/** 金额保留两位小数（四舍五入） */
function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function timestamp(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toOrderItem(row: OrderItemRow): OrderItem {
  return {
    id: row.id,
    lineNo: row.lineNo,
    storeGoodsId: row.storeGoodsId,
    goodsId: row.goodsId,
    goodsName: row.goodsName,
    unitPrice: Number(row.unitPrice),
    pricingType: row.pricingType as OrderItem["pricingType"],
    unit: row.unit,
    quantity: row.quantity,
    weight: row.weight === null ? null : Number(row.weight),
    lineAmount: Number(row.lineAmount),
    remark: row.remark,
  };
}

function toOrder(row: OrderRow, items?: OrderItemRow[]): Order {
  return {
    id: row.id,
    orderNo: row.orderNo,
    storeId: row.storeId,
    status: row.status as Order["status"],
    dineType: row.dineType as Order["dineType"],
    tableNo: row.tableNo,
    totalAmount: Number(row.totalAmount),
    createdBy: row.createdBy,
    remark: row.remark,
    createdAt: row.createdAt.toISOString(),
    paidAt: timestamp(row.paidAt),
    completedAt: timestamp(row.completedAt),
    cancelledAt: timestamp(row.cancelledAt),
    ...(items ? { items: items.map(toOrderItem) } : {}),
  };
}

/** 生成人类可读单号：SO-YYYYMMDD-<4位日内序号> */
function buildOrderNo(now: Date, todayCount: number): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `SO-${y}${m}${d}-${String(todayCount + 1).padStart(4, "0")}`;
}

/**
 * 下单（代客点单）：
 * - 数据范围校验（门店职能线在范围内可写；财务只读拒绝）
 * - 单事务内锁 store_goods 行，读稳定售价与在售状态，写死快照
 * - 金额由后端算，不信任前端
 */
export async function createOrder(input: CreateOrderInput): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);

  const createdBy = getContext().userId;
  if (!createdBy) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别下单员工", 401);
  }

  const now = new Date();
  const result = await db.transaction(async (tx) => {
    // 当日订单数：序号基础（唯一约束兜底并发重复）
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const [countRow] = await tx
      .select({ value: sql<number>`count(*)::int` })
      .from(orders)
      .where(gte(orders.createdAt, dayStart));
    const dayCount = countRow?.value ?? 0;

    const storeGoodsIds = [...new Set(input.items.map((i) => i.storeGoodsId))];
    // 行锁：与改价/下架入口互斥，锁住后读到稳定的售价与状态
    const lockedRows = await tx
      .select({ sg: storeGoods, g: goods })
      .from(storeGoods)
      .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
      .where(inArray(storeGoods.id, storeGoodsIds))
      .for("update", { of: [storeGoods] });

    const byId = new Map(lockedRows.map((r) => [r.sg.id, r]));

    let total = 0;
    const itemRows: NewOrderItemRow[] = [];
    for (const [index, item] of input.items.entries()) {
      const found = byId.get(item.storeGoodsId);
      if (!found || found.sg.storeId !== input.storeId) {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选商品不属于该门店", 400);
      }
      if (found.g.status === "DISABLED") {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `商品「${found.g.name}」已停用，不可下单`, 400);
      }
      if (found.sg.status !== "ON_SALE") {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `商品「${found.g.name}」当前不可售`, 400);
      }

      const unitPrice = Number(found.sg.price);
      const pricingType = found.g.pricingType;
      let quantity = 1;
      let weight: number | null = null;
      let amount: number;

      if (pricingType === "WEIGHTED") {
        if (item.weight === undefined) {
          throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `商品「${found.g.name}」为称重商品，须录入重量`, 400);
        }
        weight = item.weight;
        amount = money(unitPrice * weight);
      } else {
        quantity = item.quantity ?? 1;
        if (item.weight !== undefined) {
          throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `商品「${found.g.name}」为计件商品，不按重量结算`, 400);
        }
        amount = money(unitPrice * quantity);
      }
      total = money(total + amount);

      itemRows.push({
        orderId: "", // 订单头写完后回填
        lineNo: index + 1,
        storeGoodsId: found.sg.id,
        goodsId: found.g.id,
        goodsName: found.g.name, // 快照：下单时名称
        unitPrice: String(unitPrice), // 快照：下单时门店售价
        pricingType: pricingType as NewOrderItemRow["pricingType"],
        unit: found.g.unit,
        quantity,
        weight: weight === null ? null : String(weight),
        lineAmount: String(amount), // 快照：落库定值
        remark: item.remark ?? null,
      });
    }

    const orderRow = await orderRepo.insertInTx(tx, {
      orderNo: buildOrderNo(now, dayCount),
      storeId: input.storeId,
      status: "CREATED",
      dineType: input.dineType,
      tableNo: input.tableNo ?? null,
      totalAmount: String(total),
      createdBy,
      remark: input.remark ?? null,
    });

    await orderRepo.insertItemsInTx(
      tx,
      itemRows.map((r) => ({ ...r, orderId: orderRow.id })),
    );
    return orderRow;
  });

  const items = await orderRepo.listItems(result.id);
  return toOrder(result, items);
}

/** 订单列表（数据范围内）；详情通过 getOrder 单独取 */
export async function listOrders(query: ListOrdersQuery): Promise<{ list: Order[]; total: number }> {
  const scope = await resolveStoreScope();
  // 跨店（超管/财务）不额外限制；门店职能线限可见门店集合，空集合查不到任何订单
  const storeIds = scope.crossStore ? undefined : scope.storeIds;
  const { rows, total } = await orderRepo.list(query, storeIds);
  return { list: rows.map((r) => toOrder(r)), total };
}

/** 订单详情（含快照行） */
export async function getOrder(id: string): Promise<Order> {
  const scope = await resolveStoreScope();
  const row = await orderRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
  assertStoreInScope(scope, row.storeId);
  const items = await orderRepo.listItems(id);
  return toOrder(row, items);
}

/**
 * 状态流转：读当前状态 → 校验守卫 → 写新状态 + 时间戳。
 * 用行锁防并发：两个管理员同时收款不会重复处理（终态守卫 + 锁串行化）。
 */
export async function updateOrderStatus(id: string, input: UpdateOrderStatusInput): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  const result = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    const row = locked as OrderRow;
    assertStoreInScope(scope, row.storeId);

    const target = input.status;
    if (!ORDER_STATUS_TRANSITIONS[row.status as OrderStatus]?.includes(target)) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${row.status}」不可流转为「${target}」`,
        409,
      );
    }

    const now = new Date();
    const patch: { status: OrderStatus; paidAt?: Date; completedAt?: Date; cancelledAt?: Date } = {
      status: target,
    };
    if (target === "PAID") patch.paidAt = now;
    if (target === "COMPLETED") patch.completedAt = now;
    if (target === "CANCELLED") patch.cancelledAt = now;

    const updated = await orderRepo.updateStatusInTx(tx, id, patch);
    return updated!;
  });

  const items = await orderRepo.listItems(id);
  return toOrder(result, items);
}
