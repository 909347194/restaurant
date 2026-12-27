/**
 * stock 业务逻辑：采购入库 + 库存台账。
 * 权限：采购/盘点写入为超管 + 门店管理层（路由静态门槛 + service 数据范围双重校验）；
 *       台账读按 resolveStoreScope（超管/财务跨店只读、门店职能限本店）。
 * 成本：采购审核入库时在事务内按移动加权平均重算库存成本，并写库存流水留痕。
 */
import {
  ERROR_CODES,
  SOCKET_EVENTS,
  WRITE_SOURCE,
  type CreateInventoryCountInput,
  type PurchaseApprovedEventPayload,
  type PurchaseCreatedEventPayload,
  type CreatePurchaseInput,
  type Inventory,
  type InventoryCount,
  type InventoryCountItem,
  type InventoryMovement,
  type ListInventoryCountsQuery,
  type ListInventoryMovementsQuery,
  type ListInventoryQuery,
  type ListPurchasesQuery,
  type PurchaseOrder,
  type ReviewInventoryCountInput,
  type WriteSource,
} from "@restaurant/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { currentWriteSource } from "../../core/auth/token-source.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import { emitToStore } from "../../infra/socket/socket.gateway.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { beijingBizDate } from "@restaurant/shared";
import { createPayableForPurchaseTx } from "../payable/payable.index.js";
import { payableRepo } from "../payable/payable.repo.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { goodsRepo, storeRepo } from "../store/store.repo.js";
import { goods, stores } from "../store/store.table.js";
import { buildStoreVisibilityContext, isGoodsVisibleToStore } from "../store/store.visibility.js";
import {
  inventoryCountItems,
  inventoryCounts,
  inventoryMovements,
  inventories,
  purchaseOrderItems,
  purchaseOrders,
  type InventoryCountItemRow,
  type InventoryCountRow,
  type InventoryRow,
  type PurchaseOrderRow,
} from "./stock.table.js";
import {
  inventoryCountRepo,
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

/**
 * 采购 / 盘点的端分工（2026-12-21 用户定调）：
 * - 「收集」在 desktop 工作台（店长工作台：店长/经理；厨师长工作台：厨师长/副厨师长）——采购建单、盘点录入；
 * - 「核对」在 web-management——采购审核入库、盘点单核对（确认调账 / 驳回）。
 * 两端共用同一权限码（stock:purchase:write / stock:adjust:write），所以端分工靠令牌来源硬拦
 * （同门店菜品写入口的 `assertStoreMenuWriteSource` 范式）+ 前端入口收敛双保险。
 */
export const STOCK_PURCHASE_APPROVE_SOURCE_DENIED_MESSAGE =
  "采购入库核对请在网页管理端「采购入库」完成（桌面端只负责建单录入）";
export const STOCK_COUNT_CREATE_SOURCE_DENIED_MESSAGE =
  "盘点录入请在收银台桌面端「店长工作台 / 厨师长工作台 · 库存」完成";
export const STOCK_COUNT_REVIEW_SOURCE_DENIED_MESSAGE =
  "盘点核对请在网页管理端「盘点核对」完成（桌面端只负责录入）";

/** 来源端断言：当前写操作的来源端必须是 expected，否则 403（与权限码门槛叠加，不替代）。 */
function assertWriteSource(expected: WriteSource, message: string): void {
  if (currentWriteSource() !== expected) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, message, 403);
  }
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
    supplierId: row.supplierId,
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

  // 供应商主数据优先：传了 supplierId 就按主数据名称快照，避免同一家店写成两个名字
  let supplierId: string | null = null;
  let supplierName: string | null = input.supplierName ?? null;
  if (input.supplierId) {
    const supplier = await payableRepo.findSupplierById(input.supplierId);
    if (!supplier) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "供应商不存在", 400);
    if (supplier.status !== "ACTIVE") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "该供应商已停用，不可用于新采购单", 400);
    }
    supplierId = supplier.id;
    supplierName = supplier.name;
  }

  const created = await db.transaction(async (tx) => {
    const [order] = await tx
      .insert(purchaseOrders)
      .values({
        orderNo,
        storeId: input.storeId,
        supplierName,
        supplierId,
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
  // 事务提交后广播「门店新建采购单」：总部待办中心按数据范围订阅门店 Room，即时刷新待核对计数
  const createdPayload: PurchaseCreatedEventPayload = {
    storeId: input.storeId,
    purchaseOrderId: created.id,
    orderNo: created.orderNo,
    operatorName: operator.name,
    totalAmount: Number(created.totalAmount),
    at: new Date().toISOString(),
  };
  emitToStore(input.storeId, SOCKET_EVENTS.PURCHASE_CREATED, createdPayload);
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
  assertWriteSource(WRITE_SOURCE.WEB, STOCK_PURCHASE_APPROVE_SOURCE_DENIED_MESSAGE);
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

    // 应付闭环：审核入库即生成一条应付（同事务，入库与欠款不会一半成功）
    await createPayableForPurchaseTx(tx, {
      storeId: locked.storeId,
      supplierId: locked.supplierId,
      supplierName: locked.supplierName,
      purchaseOrderId: locked.id,
      purchaseOrderNo: locked.orderNo,
      amount: locked.totalAmount,
      bizDate: beijingBizDate(approvedAt),
      note: locked.note,
    });
    return updated!;
  });

  // 事务提交后广播「采购单已核对入库」：门店建单端收到回音，失效列表与库存台账缓存
  const approvedPayload: PurchaseApprovedEventPayload = {
    storeId: result.storeId,
    purchaseOrderId: result.id,
    orderNo: result.orderNo,
    approvedByName: operator.name,
    at: new Date().toISOString(),
  };
  emitToStore(result.storeId, SOCKET_EVENTS.PURCHASE_APPROVED, approvedPayload);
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

// ---------- 库存盘点单（迁移 0047：门店录入 → 管理端核对） ----------

/** 盘点单号：IC-YYYYMMDD-6位补零序号（序列全局唯一，与采购单号同方案，按北京自然日）。 */
async function nextCountNo(): Promise<string> {
  const d = new Date(Date.now() + 8 * 3_600_000);
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const result = await db.execute<{ seq: number }>(sql`select nextval('inventory_count_no_seq')::int as seq`);
  const seq = (result as unknown as { rows: Array<{ seq: number }> }).rows[0]!.seq;
  return `IC-${ymd}-${String(seq).padStart(6, "0")}`;
}

function toCountItem(row: InventoryCountItemRow): InventoryCountItem {
  return {
    id: row.id,
    countId: row.countId,
    goodsId: row.goodsId,
    goodsName: row.goodsName,
    unit: row.unit,
    bookQuantity: Number(row.bookQuantity),
    countedQuantity: Number(row.countedQuantity),
    diff: Number(row.diff),
  };
}

function toCount(
  row: InventoryCountRow,
  storeName?: string,
  items?: InventoryCountItem[],
): InventoryCount {
  return {
    id: row.id,
    countNo: row.countNo,
    storeId: row.storeId,
    ...(storeName !== undefined ? { storeName } : {}),
    status: row.status as InventoryCount["status"],
    note: row.note,
    createdById: row.createdBy,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    reviewedByName: row.reviewedByName,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    reviewNote: row.reviewNote,
    source: row.source as InventoryCount["source"],
    reviewedSource: (row.reviewedSource as WriteSource | null) ?? null,
    ...(items !== undefined ? { items } : {}),
  };
}

async function getCountItems(countId: string): Promise<InventoryCountItem[]> {
  const rows = await inventoryCountRepo.listItems(countId);
  return rows.map(toCountItem);
}

/**
 * 录入盘点单（桌面工作台：店长/经理、厨师长）。
 * 只快照提交时账面数量与实盘数量，**不改库存**；核对确认在管理端进行。
 */
export async function createInventoryCount(input: CreateInventoryCountInput): Promise<InventoryCount> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);
  assertWriteSource(WRITE_SOURCE.DESKTOP_WORKBENCH, STOCK_COUNT_CREATE_SOURCE_DENIED_MESSAGE);
  const operator = await currentOperator();

  const store = await storeRepo.findById(input.storeId);
  if (!store) throw new BusinessError(ERROR_CODES.NOT_FOUND, "门店不存在", 404);

  // 商品存在 + 对该门店可见（与采购同一口径，不允许盘不可售卖的商品）
  const goodsRows = await Promise.all(input.items.map((item) => goodsRepo.findById(item.goodsId)));
  for (let i = 0; i < goodsRows.length; i += 1) {
    if (!goodsRows[i]) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `第 ${i + 1} 条明细商品不存在`, 400);
    }
  }
  const visibility = await buildStoreVisibilityContext(input.storeId);
  for (let i = 0; i < goodsRows.length; i += 1) {
    const g = goodsRows[i]!;
    if (!isGoodsVisibleToStore(visibility, g)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `第 ${i + 1} 条商品「${g.name}」对该门店不可盘点`,
        400,
      );
    }
  }

  // 提交时账面快照：一次性读本店已有库存行（无账面按 0 计）
  const goodsIds = input.items.map((item) => item.goodsId);
  const inventoryRows = await db
    .select()
    .from(inventories)
    .where(and(eq(inventories.storeId, input.storeId), inArray(inventories.goodsId, goodsIds)));
  const bookByGoods = new Map(inventoryRows.map((r) => [r.goodsId, r.quantity]));

  const countNo = await nextCountNo();
  const created = await db.transaction(async (tx) => {
    const [count] = await tx
      .insert(inventoryCounts)
      .values({
        countNo,
        storeId: input.storeId,
        status: "PENDING",
        note: input.note ?? null,
        createdBy: operator.id,
        createdByName: operator.name,
        source: currentWriteSource(),
      })
      .returning();
    if (!count) throw new Error("创建盘点单失败");
    await tx.insert(inventoryCountItems).values(
      input.items.map((item, i) => {
        const g = goodsRows[i]!;
        const book = bookByGoods.get(item.goodsId) ?? "0";
        const diff = item.countedQuantity - Number(book);
        return {
          countId: count.id,
          goodsId: item.goodsId,
          goodsName: g.name,
          unit: g.unit,
          bookQuantity: book,
          countedQuantity: item.countedQuantity.toFixed(3),
          diff: diff.toFixed(3),
        };
      }),
    );
    return count;
  });

  return toCount(created, store.name, await getCountItems(created.id));
}

/** 盘点单列表（按数据范围；支持门店与状态过滤）。 */
export async function listInventoryCounts(
  query: ListInventoryCountsQuery,
): Promise<{ list: InventoryCount[]; total: number }> {
  const scope = await resolveStoreScope();
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  const storeIds = query.storeId ? [query.storeId] : scope.storeIds;
  const { rows, total } = await inventoryCountRepo.list(storeIds, query);
  return { list: rows.map((r) => toCount(r.count, r.storeName)), total };
}

async function getCountInScope(id: string): Promise<{ row: InventoryCountRow; storeName: string }> {
  const row = await inventoryCountRepo.findById(id);
  if (!row) throw new BusinessError(ERROR_CODES.NOT_FOUND, "盘点单不存在", 404);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, row.storeId);
  const [store] = await db.select({ name: stores.name }).from(stores).where(eq(stores.id, row.storeId));
  return { row, storeName: store?.name ?? "" };
}

/** 盘点单详情（含明细）。 */
export async function getInventoryCount(id: string): Promise<InventoryCount> {
  const { row, storeName } = await getCountInScope(id);
  return toCount(row, storeName, await getCountItems(row.id));
}

/**
 * 管理端核对盘点单：
 * - CONFIRM：事务内按明细逐条按「实盘 − 提交时账面」的差额调账（保留提交后发生的销售扣减），
 *   写 COUNT_ADJUST 流水（ref_type=INVENTORY_COUNT，ref_id=盘点单 id，reason 带单号与核对意见）；
 *   只改数量、不动平均成本；差额为 0 的行不写流水；
 * - REJECT：只记驳回原因与核对人，不改库存，门店可重新录入；
 * - 已核对/已驳回的单据再次核对 → 409（幂等保护）。
 */
export async function reviewInventoryCount(
  id: string,
  input: ReviewInventoryCountInput,
): Promise<InventoryCount> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertWriteSource(WRITE_SOURCE.WEB, STOCK_COUNT_REVIEW_SOURCE_DENIED_MESSAGE);
  const operator = await currentOperator();
  const writeSource = currentWriteSource();

  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(inventoryCounts)
      .where(eq(inventoryCounts.id, id))
      .for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "盘点单不存在", 404);
    assertStoreInScope(scope, locked.storeId);
    if (locked.status !== "PENDING") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "盘点单已核对，不可重复处理", 409);
    }

    const items = await tx
      .select()
      .from(inventoryCountItems)
      .where(eq(inventoryCountItems.countId, id));
    const now = new Date();
    const reviewNote = input.note?.trim() ? input.note.trim() : null;

    if (input.action === "CONFIRM") {
      const reason = `盘点核对 ${locked.countNo}${reviewNote ? `：${reviewNote}` : ""}`.slice(0, 200);
      for (const item of items) {
        const delta = Number(item.countedQuantity) - Number(item.bookQuantity);
        // 确保账面行存在（原子建 0 行），再 FOR UPDATE 串行读到当前值
        await tx
          .insert(inventories)
          .values({ storeId: locked.storeId, goodsId: item.goodsId, quantity: "0", avgCost: "0" })
          .onConflictDoNothing({ target: [inventories.storeId, inventories.goodsId] });
        const [current] = await tx
          .select()
          .from(inventories)
          .where(
            and(eq(inventories.storeId, locked.storeId), eq(inventories.goodsId, item.goodsId)),
          )
          .for("update");
        if (!current) throw new Error("盘点读取库存账面失败");

        if (Math.abs(delta) < 1e-9) continue;
        const currentQty = Number(current.quantity);
        // 差额调账：按差额增减，不用「设目标值」硬覆盖（保留提交后发生的销售扣减）；负数按 0 封底
        const nextQty = Math.max(0, Math.round((currentQty + delta) * 1000) / 1000);
        const applied = Math.round((nextQty - currentQty) * 1000) / 1000;
        if (Math.abs(applied) < 1e-9) continue;

        await tx
          .update(inventories)
          .set({ quantity: nextQty.toFixed(3), updatedAt: now })
          .where(eq(inventories.id, current.id));
        await tx.insert(inventoryMovements).values({
          storeId: locked.storeId,
          goodsId: item.goodsId,
          type: "COUNT_ADJUST",
          qtyDelta: applied.toFixed(3),
          avgCostAfter: current.avgCost,
          refType: "INVENTORY_COUNT",
          refId: locked.id,
          reason,
          operatorId: operator.id,
          operatorName: operator.name,
          source: writeSource,
        });
      }
    }

    await tx
      .update(inventoryCounts)
      .set({
        status: input.action === "CONFIRM" ? "CONFIRMED" : "REJECTED",
        reviewedBy: operator.id,
        reviewedByName: operator.name,
        reviewedAt: now,
        reviewNote,
        reviewedSource: writeSource,
        updatedAt: now,
      })
      .where(eq(inventoryCounts.id, id));
  });

  return getInventoryCount(id);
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
