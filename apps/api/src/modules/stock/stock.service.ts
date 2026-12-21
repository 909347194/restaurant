/**
 * stock 业务逻辑：采购入库 + 库存台账。
 * 权限：采购/盘点写入为超管 + 门店管理层（路由静态门槛 + service 数据范围双重校验）；
 *       台账读按 resolveStoreScope（超管/财务跨店只读、门店职能限本店）。
 * 成本：采购审核入库时在事务内按移动加权平均重算库存成本，并写库存流水留痕。
 */
import {
  ERROR_CODES,
  type AdjustInventoryInput,
  type CreatePurchaseInput,
  type Inventory,
  type InventoryMovement,
  type ListInventoryMovementsQuery,
  type ListInventoryQuery,
  type ListPurchasesQuery,
  type PurchaseOrder,
  type WriteSource,
} from "@restaurant/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { currentWriteSource } from "../../core/auth/token-source.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { goodsRepo, storeRepo } from "../store/store.repo.js";
import { goods, stores } from "../store/store.table.js";
import { buildStoreVisibilityContext, isGoodsVisibleToStore } from "../store/store.visibility.js";
import {
  inventoryMovements,
  inventories,
  purchaseOrderItems,
  purchaseOrders,
  type InventoryRow,
  type PurchaseOrderRow,
} from "./stock.table.js";
import {
  inventoryMovementRepo,
  inventoryRepo,
  purchaseRepo,
} from "./stock.repo.js";

/**
 * B6：采购单号改用数据库序列（对齐 order_no_seq 方案），彻底消除随机号碰撞。
 * 格式 PO-YYYYMMDD-6位补零序号；序列全局唯一，DB 唯一约束仍作兜底。
 */
async function nextOrderNo(): Promise<string> {
  // 单据日期与账务口径统一按北京自然日（UTC+8），不依赖服务器本地时区
  const d = new Date(Date.now() + 8 * 3_600_000);
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const result = await db.execute<{ seq: number }>(sql`select nextval('purchase_order_no_seq')::int as seq`);
  const seq = (result as unknown as { rows: Array<{ seq: number }> }).rows[0]!.seq;
  return `PO-${ymd}-${String(seq).padStart(6, "0")}`;
}

/** E5：金额用整数分计算，杜绝浮点累加误差；结果单位为「分」。 */
function calcAmountCents(quantity: number, unitCost: number): number {
  return Math.round(quantity * unitCost * 100);
}

/** 分 → 元字符串（写 numeric 列）。 */
function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** 当前操作人（姓名快照写单据与流水，避免后续改名影响审计）。 */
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

function toPurchase(row: PurchaseOrderRow, storeName?: string, items?: PurchaseOrder["items"]): PurchaseOrder {
  return {
    id: row.id,
    orderNo: row.orderNo,
    storeId: row.storeId,
    ...(storeName !== undefined ? { storeName } : {}),
    supplierName: row.supplierName,
    status: row.status as PurchaseOrder["status"],
    totalAmount: Number(row.totalAmount),
    note: row.note,
    operatorId: row.operatorId,
    operatorName: row.operatorName,
    approvedByName: row.approvedByName,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    source: row.source as PurchaseOrder["source"],
    approvedSource: (row.approvedSource as WriteSource | null) ?? null,
    createdAt: row.createdAt.toISOString(),
    ...(items !== undefined ? { items } : {}),
  };
}

function toInventory(
  row: InventoryRow,
  names: { goodsName: string; goodsCode: string; unit: string; storeName?: string },
): Inventory {
  return {
    id: row.id,
    storeId: row.storeId,
    ...(names.storeName !== undefined ? { storeName: names.storeName } : {}),
    goodsId: row.goodsId,
    goodsName: names.goodsName,
    goodsCode: names.goodsCode,
    unit: names.unit,
    quantity: Number(row.quantity),
    avgCost: Number(row.avgCost),
    amount: Number(row.quantity) * Number(row.avgCost),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------- 采购单 ----------

/** 新建采购单（草稿）：校验门店与商品、服务端计算金额，不触碰库存。 */
export async function createPurchase(input: CreatePurchaseInput): Promise<PurchaseOrder> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);

  const operator = await currentOperator();
  const store = await storeRepo.findById(input.storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  // 一次性取全部商品，缺失即拒绝（不部分成功）
  const rows = await Promise.all(input.items.map((item) => goodsRepo.findById(item.goodsId)));
  for (let i = 0; i < rows.length; i += 1) {
    if (!rows[i]) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `第 ${i + 1} 条明细商品不存在`, 400);
    }
  }

  // B4：商品必须对该门店分发可见（品牌停用 / PARTIAL 未授权），避免给不售卖该商品的门店入库
  const visibility = await buildStoreVisibilityContext(input.storeId);
  for (let i = 0; i < rows.length; i += 1) {
    const g = rows[i]!;
    if (g.status !== "ENABLED" || !isGoodsVisibleToStore(visibility, g)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `第 ${i + 1} 条商品「${g.name}」对该门店不可采购（未启用或未分发）`,
        400,
      );
    }
  }

  // E4/E5：整数分计算金额，itemValues 只含可直写 DB 的字段，无临时字段
  const itemValues = input.items.map((item, i) => {
    const goodsRow = rows[i]!;
    return {
      goodsId: item.goodsId,
      goodsName: goodsRow.name,
      unit: goodsRow.unit,
      quantity: String(item.quantity),
      unitCost: String(item.unitCost),
      amount: centsToAmount(calcAmountCents(item.quantity, item.unitCost)),
    };
  });
  const totalCents = input.items.reduce(
    (sum, item) => sum + calcAmountCents(item.quantity, item.unitCost),
    0,
  );
  const orderNo = await nextOrderNo();

  const created = await db.transaction(async (tx) => {
    const [order] = await tx
      .insert(purchaseOrders)
      .values({
        orderNo,
        storeId: input.storeId,
        supplierName: input.supplierName ?? null,
        status: "DRAFT",
        totalAmount: centsToAmount(totalCents),
        note: input.note ?? null,
        operatorId: operator.id,
        operatorName: operator.name,
        source: currentWriteSource(),
      })
      .returning();
    if (!order) throw new Error("创建采购单失败");
    await tx.insert(purchaseOrderItems).values(
      itemValues.map((item) => ({
        purchaseOrderId: order.id,
        goodsId: item.goodsId,
        goodsName: item.goodsName,
        unit: item.unit,
        quantity: item.quantity,
        unitCost: item.unitCost,
        amount: item.amount,
      })),
    );
    return order;
  });
  return toPurchase(created, store.name, await getPurchaseItems(created.id));
}

async function getPurchaseItems(purchaseOrderId: string): Promise<PurchaseOrder["items"]> {
  const rows = await purchaseRepo.listItems(purchaseOrderId);
  return rows.map((r) => ({
    id: r.id,
    purchaseOrderId: r.purchaseOrderId,
    goodsId: r.goodsId,
    goodsName: r.goodsName,
    unit: r.unit,
    quantity: Number(r.quantity),
    unitCost: Number(r.unitCost),
    amount: Number(r.amount),
  }));
}

async function getPurchaseInScope(id: string): Promise<{ row: PurchaseOrderRow; storeName: string }> {
  const row = await purchaseRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "采购单不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, row.storeId);
  const [store] = await db.select({ name: stores.name }).from(stores).where(eq(stores.id, row.storeId));
  return { row, storeName: store?.name ?? "" };
}

export async function getPurchase(id: string): Promise<PurchaseOrder> {
  const { row, storeName } = await getPurchaseInScope(id);
  return toPurchase(row, storeName, await getPurchaseItems(row.id));
}

/** 采购单列表（按数据范围）。 */
export async function listPurchases(query: ListPurchasesQuery): Promise<{ list: PurchaseOrder[]; total: number }> {
  const scope = await resolveStoreScope();
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const { rows, total } = await purchaseRepo.list(storeIds, query);
  return {
    list: rows.map((r) => toPurchase(r.order, r.storeName)),
    total,
  };
}

/**
 * 审核入库（核心）：事务内按明细逐条更新库存账面并写流水。
 * - 已审核的单据拒绝重复审核（409），避免重复入库；
 * - B2：库存账面用 PG 原生 UPSERT（ON CONFLICT DO UPDATE）原子写入，
 *   移动加权平均完全在 PG numeric 上计算，彻底消除「首次入库 select-for-update 锁不到行 →
 *   并发 insert 撞唯一约束 500」的竞态，也避免 JS 浮点误差（E5）；
 * - 采购单行锁仍保留，防止同一单据被并发重复审核。
 */
export async function approvePurchase(id: string): Promise<PurchaseOrder> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  const result = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, id))
      .for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "采购单不存在", 404);
    assertStoreInScope(scope, locked.storeId);
    if (locked.status === "APPROVED") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "采购单已入库，不可重复审核", 409);
    }

    const items = await tx
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, id));
    if (items.length === 0) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "采购单无明细，不可入库", 400);
    }

    const approvedAt = new Date();
    const movementValues: Array<{
      storeId: string;
      goodsId: string;
      type: "PURCHASE";
      qtyDelta: string;
      avgCostAfter: string;
      refType: string;
      refId: string;
      operatorId: string;
      operatorName: string;
      source: WriteSource;
    }> = [];
    const writeSource = currentWriteSource();

    for (const item of items) {
      const inQty = item.quantity; // DB numeric 字符串，原样传 PG 参与 numeric 运算
      const inCost = item.unitCost;
      // B2 核心：原子 UPSERT。首次插入的 avg_cost 直接放本次单价（此时数量=本次量，均价即单价）；
      // 冲突时用 PG numeric 重算移动加权平均，全过程无应用层浮点、无 select-then-insert 竞态。
      // EXCLUDED.quantity / EXCLUDED.avg_cost 即本次入库的数量与单价。
      const [row] = await tx
        .insert(inventories)
        .values({
          storeId: locked.storeId,
          goodsId: item.goodsId,
          quantity: inQty,
          avgCost: inCost,
          updatedAt: approvedAt,
        })
        .onConflictDoUpdate({
          target: [inventories.storeId, inventories.goodsId],
          set: {
            quantity: sql`${inventories.quantity} + excluded.quantity`,
            avgCost: sql`round(((${inventories.quantity} * ${inventories.avgCost} + excluded.quantity * excluded.avg_cost) / (${inventories.quantity} + excluded.quantity)), 4)`,
            updatedAt: approvedAt,
          },
        })
        .returning({ quantity: inventories.quantity, avgCost: inventories.avgCost });

      movementValues.push({
        storeId: locked.storeId,
        goodsId: item.goodsId,
        type: "PURCHASE",
        qtyDelta: inQty,
        avgCostAfter: row!.avgCost, // UPSERT 回读的变动后均价，流水与账面严格同源
        refType: "PURCHASE_ORDER",
        refId: locked.id,
        operatorId: operator.id,
        operatorName: operator.name,
        source: writeSource,
      });
    }

    await tx.insert(inventoryMovements).values(movementValues);
    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: "APPROVED",
        approvedBy: operator.id,
        approvedByName: operator.name,
        approvedAt,
        approvedSource: writeSource,
        updatedAt: approvedAt,
      })
      .where(eq(purchaseOrders.id, id))
      .returning();
    return updated!;
  });

  return toPurchase(result, undefined, await getPurchaseItems(result.id));
}

// ---------- 库存台账 ----------

/** 库存台账（按数据范围）。 */
export async function listInventory(query: ListInventoryQuery): Promise<{ list: Inventory[]; total: number }> {
  const scope = await resolveStoreScope();
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const { rows, total } = await inventoryRepo.list(storeIds, query);
  return {
    list: rows.map((r) => toInventory(r.inventory, {
      goodsName: r.goodsName,
      goodsCode: r.goodsCode,
      unit: r.unit,
      storeName: r.storeName,
    })),
    total,
  };
}

/** 库存流水（台账行下钻；按数据范围）。 */
export async function listInventoryMovements(
  query: ListInventoryMovementsQuery,
): Promise<{ list: InventoryMovement[]; total: number }> {
  const scope = await resolveStoreScope();
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const { rows, total } = await inventoryMovementRepo.list(storeIds, query);
  const goodsIds = [...new Set(rows.map((r) => r.goodsId))];
  const goodsRows = goodsIds.length > 0
    ? await db.select({ id: goods.id, name: goods.name }).from(goods).where(inArray(goods.id, goodsIds))
    : [];
  const nameById = new Map(goodsRows.map((g) => [g.id, g.name]));
  return {
    list: rows.map((r) => ({
      id: r.id,
      storeId: r.storeId,
      goodsId: r.goodsId,
      ...(nameById.has(r.goodsId) ? { goodsName: nameById.get(r.goodsId) } : {}),
      type: r.type as InventoryMovement["type"],
      qtyDelta: Number(r.qtyDelta),
      avgCostAfter: Number(r.avgCostAfter),
      source: r.source as InventoryMovement["source"],
      refType: r.refType,
      refId: r.refId,
      reason: r.reason,
      operatorId: r.operatorId,
      operatorName: r.operatorName,
      createdAt: r.createdAt.toISOString(),
    })),
    total,
  };
}

// ---------- 库存盘点调整（B3） ----------

/**
 * 盘点调整：把某店某商品的账面数量校正为实盘 targetQuantity。
 * - 采用「设目标值」而非「增减量」，并发下两次调整互不覆盖；
 * - 只改数量、不动平均成本（盘盈亏不重塑采购成本口径）；
 * - 差额写 COUNT_ADJUST 流水，reason 必填并持久化，误审核纠正也有据可查；
 * - 目标值与当前一致时不产生流水（幂等空操作）。
 */
export async function adjustInventory(input: AdjustInventoryInput): Promise<Inventory> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();

  const goodsRow = await goodsRepo.findById(input.goodsId);
  if (!goodsRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "商品不存在", 404);
  // B4 复用：盘点也只能针对该店可见的商品
  const visibility = await buildStoreVisibilityContext(input.storeId);
  if (!isGoodsVisibleToStore(visibility, goodsRow)) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "该商品对该门店不可盘点", 400);
  }

  const now = new Date();
  const target = input.targetQuantity.toFixed(3);
  const [store] = await db.select({ name: stores.name }).from(stores).where(eq(stores.id, input.storeId));

  const finalRow = await db.transaction(async (tx) => {
    // 盘点低频：先确保账面行存在（原子建 0 行），再 FOR UPDATE 串行读到旧值
    await tx
      .insert(inventories)
      .values({ storeId: input.storeId, goodsId: input.goodsId, quantity: "0", avgCost: "0" })
      .onConflictDoNothing({ target: [inventories.storeId, inventories.goodsId] });

    const [current] = await tx
      .select()
      .from(inventories)
      .where(and(eq(inventories.storeId, input.storeId), eq(inventories.goodsId, input.goodsId)))
      .for("update");
    if (!current) throw new Error("盘点读取库存账面失败");

    const delta = Number(target) - Number(current.quantity);
    if (Math.abs(delta) > 1e-9) {
      // 数量变化：更新账面 + 写差额流水（avgCostAfter 保持当前均价）
      const [updated] = await tx
        .update(inventories)
        .set({ quantity: target, updatedAt: now })
        .where(eq(inventories.id, current.id))
        .returning();
      await tx.insert(inventoryMovements).values({
        storeId: input.storeId,
        goodsId: input.goodsId,
        type: "COUNT_ADJUST",
        qtyDelta: delta.toFixed(3),
        avgCostAfter: current.avgCost,
        refType: "STOCK_COUNT",
        reason: input.reason,
        operatorId: operator.id,
        operatorName: operator.name,
        source: currentWriteSource(),
      });
      return updated!;
    }
    return current; // 目标值未变：幂等空操作，不写流水
  });

  return toInventory(finalRow, {
    goodsName: goodsRow.name,
    goodsCode: goodsRow.code,
    unit: goodsRow.unit,
    storeName: store?.name,
  });
}

// ---------- 业务事件钩子（供 order / order-adjustment 在各自事务内调用） ----------

/** 调用方事务句柄：扣减/冲回必须与收款、售后写在同一个数据库事务里。 */
export type StockTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 库存变动行：quantity 已按计价口径换算（计件取 quantity，称重取 weight），单位与 inventories 一致。 */
export interface StockMutationLine {
  goodsId: string;
  quantity: number;
}

export interface StockMutationInput {
  storeId: string;
  /** 来源单据 ID：订单或售后调整单，写入流水 ref_id */
  refId: string;
  operatorId: string;
  operatorName: string;
  lines: StockMutationLine[];
  /** 写操作来源端：缺省按当前请求上下文推导（POS 收款 = desktop-workbench；顾客自助 = system） */
  source?: WriteSource;
}

/**
 * 收款业务事件 → 销售扣减（SALE 流水）。
 *
 * 边界：这是 API 内部的领域事件，不是端对端直连。任何端发起的收款都经 API 落地，
 * 由 API 在同一事务内扣库存；web-management / desktop / KDS 只消费结果，不互操作库存。
 *
 * 取舍：库存是参考值，缺账面或数量不足时只记告警并跳过该行，**不阻断收款**；
 * 跳过行不写流水，保证流水与账面恒等。数量与均价运算全在 PG numeric 上完成。
 */
export async function deductForOrderTx(tx: StockTx, input: StockMutationInput): Promise<void> {
  for (const line of input.lines) {
    if (!(line.quantity > 0)) continue;
    const delta = line.quantity.toFixed(3);
    const [row] = await tx
      .update(inventories)
      .set({ quantity: sql`round(${inventories.quantity} - ${delta}, 3)`, updatedAt: new Date() })
      .where(
        and(
          eq(inventories.storeId, input.storeId),
          eq(inventories.goodsId, line.goodsId),
          sql`${inventories.quantity} >= ${delta}`,
        ),
      )
      .returning({ avgCost: inventories.avgCost });

    if (!row) {
      pinoLogger.warn(
        { storeId: input.storeId, goodsId: line.goodsId, orderId: input.refId, need: delta },
        "stock deduction skipped: missing or insufficient inventory",
      );
      continue;
    }

    await tx.insert(inventoryMovements).values({
      storeId: input.storeId,
      goodsId: line.goodsId,
      type: "SALE",
      qtyDelta: (-Number(delta)).toFixed(3),
      avgCostAfter: row.avgCost,
      refType: "ORDER",
      refId: input.refId,
      operatorId: input.operatorId,
      operatorName: input.operatorName,
      source: input.source ?? currentWriteSource(),
    });
  }
}

/**
 * 售后退菜业务事件 → 库存冲回（RETURN 流水）。
 * 只回补数量、不动加权成本（退回的商品按当前均价回账），保持采购成本口径稳定。
 */
export async function restockForAdjustmentTx(tx: StockTx, input: StockMutationInput): Promise<void> {
  for (const line of input.lines) {
    if (!(line.quantity > 0)) continue;
    const delta = line.quantity.toFixed(3);
    const now = new Date();
    const [row] = await tx
      .insert(inventories)
      .values({ storeId: input.storeId, goodsId: line.goodsId, quantity: delta, avgCost: "0", updatedAt: now })
      .onConflictDoUpdate({
        target: [inventories.storeId, inventories.goodsId],
        set: { quantity: sql`round(${inventories.quantity} + ${delta}, 3)`, updatedAt: now },
      })
      .returning({ avgCost: inventories.avgCost });

    await tx.insert(inventoryMovements).values({
      storeId: input.storeId,
      goodsId: line.goodsId,
      type: "RETURN",
      qtyDelta: delta,
      avgCostAfter: row!.avgCost,
      refType: "ORDER_ADJUSTMENT",
      refId: input.refId,
      operatorId: input.operatorId,
      operatorName: input.operatorName,
      source: input.source ?? currentWriteSource(),
    });
  }
}
