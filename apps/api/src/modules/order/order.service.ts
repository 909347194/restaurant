/**
 * order 业务逻辑：事务编排在此，不感知 HTTP，可被 HTTP / Agent 工具 / worker 三种入口共用。
 * 一期边界见 docs/design/2026-12-19-订单最小闭环设计.md。
 */
import {
  ERROR_CODES,
  ORDER_STATUS_TRANSITIONS,
  PERMISSIONS,
  PRINT_BIZ_TYPE,
  SOCKET_EVENTS,
  beijingBizDate,
  requiresChannelTxn,
  type BackfillChannelTxnInput,
  type CreateOrderInput,
  type ListOrdersQuery,
  type ModifierSnapshot,
  type TableServingSummary,
  type Order,
  type OrderSource,
  type PaymentMethod,
  type OrderStatus,
  type PayOrderInput,
  type ReprintOrderTicketInput,
  type SetServedItemsInput,
  type UpdateOrderItemWeightInput,
  type UpdateOrderStatusInput,
  type VoidOrderItemInput,
} from "@restaurant/shared";
import { and, asc, count, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import {
  emitToConsumerSession,
  emitToKdsStore,
  emitToStore,
  pushPendingToStore,
} from "../../infra/socket/socket.gateway.js";
import { deductForOrderTx } from "../stock/stock.index.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { verifyFundReview } from "../employee/employee.service.js";
import { recordOperationLogTx } from "../operation-log/operation-log.recorder.js";
import { attachOrderToSessionTx } from "../session/session.guard.js";
import { assertDayWritable } from "../settlement/settlement.guard.js";
import { assertStoreInScope, requireWritable, resolveStoreScope } from "../store/store.scope.js";
import { goodsSkus, optionGroups, options } from "../store/goods-option.table.js";
import { goods, stores, storeGoods } from "../store/store.table.js";
import { employees } from "../employee/employee.table.js";
import {
  enqueueBizTaskTx,
  getPrintContentSettings,
  hasKitchenTaskInTx,
  listPrinters,
  safeEnqueueBizTaskTx,
} from "../print/print.index.js";
import { adjustmentRepo } from "./order-adjustment.repo.js";
import { toOrderAdjustment } from "./order-adjustment.mapper.js";
import { toOrder } from "./order.mapper.js";
import {
  buildAddPrintPayload,
  buildKitchenPrintPayload,
  buildPrecheckPrintPayload,
  buildReceiptPrintPayload,
  buildTablePrintPayload,
  buildVoidPrintPayload,
} from "./order.print.js";
import { orderRepo } from "./order.repo.js";
import { orderItems, orders, type NewOrderItemRow, type OrderRow } from "./order.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 金额保留两位小数（四舍五入） */
function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** 当前操作人（姓名快照写审计留痕，后续改名不影响历史记录）。 */
async function currentOperator(): Promise<{ id: string; name: string }> {
  const ctx = getContext();
  if (!ctx.userId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别当前操作人", 401);
  }
  const operator = await employeeRepo.findById(ctx.userId);
  if (!operator) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "当前员工不存在或已注销", 401);
  }
  return { id: operator.id, name: operator.name };
}

/** 生成人类可读单号：SO-YYYYMMDD-<至少4位全局序列序号> */
function buildOrderNo(now: Date, sequence: number): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `SO-${y}${m}${d}-${String(sequence).padStart(4, "0")}`;
}

/**
 * 下单（代客点单）：
 * - 数据范围校验（门店职能线在范围内可写；财务只读拒绝）
 * - 单事务内锁 store_goods 行，读稳定售价与在售状态，写死快照
 * - 金额由后端算，不信任前端
 */
/** 下单操作人：员工入口带工号与姓名；顾客扫码入口无工号（署名「顾客自助」） */
export interface CreateOrderActor {
  employeeId: string | null;
  operatorName: string;
  source: OrderSource;
  guestId?: string | null;
  /** 顾客登录会员（会话令牌 mid）；员工/游客单为空 */
  memberId?: string | null;
  /** 顾客客户端平台（WECHAT_MINI/H5 等） */
  clientPlatform?: string | null;
  clientRequestId?: string | null;
  /** 顾客自助下单允许称重菜先挂「待称重」（金额留空、由员工称重后录入）；员工直接下单仍需当场录入重量 */
  allowPendingWeight?: boolean;
}

export interface CreateOrderTxResult {
  orderRow: OrderRow;
  kitchenTaskNo: string | null;
  tableTaskNo: string | null;
}

/**
 * 下单事务核心：员工点单与顾客扫码提交共用（定价/规格/选项/沽清/称重/出单时机一套规则）。
 * 调用方负责事务边界与权限/会话状态校验；本函数只做落单与打印任务入队，不推实时事件。
 */
export async function createOrderInTx(
  tx: DbTx,
  input: CreateOrderInput,
  actor: CreateOrderActor,
): Promise<CreateOrderTxResult> {
  const createdBy = actor.employeeId;
  const now = new Date();
  // 堂食点单/加菜挂接桌台会话：锁会话行校验 OPEN 且同店，桌号快照跟随会话桌台
  let tableSessionId: string | null = null;
  let tableNo = input.tableNo ?? null;
  if (input.tableSessionId) {
    const attached = await attachOrderToSessionTx(tx, {
      sessionId: input.tableSessionId,
      storeId: input.storeId,
      dineType: input.dineType,
    });
    tableSessionId = attached.sessionId;
    tableNo = attached.tableName;
  }

  // 单号序号取数据库序列：并发安全，且不受历史订单 created_at 调整影响
  const orderSeq = await orderRepo.nextOrderNoSeqInTx(tx);

  const storeGoodsIds = [...new Set(input.items.map((i) => i.storeGoodsId))];
  // 行锁：与改价/下架入口互斥，锁住后读到稳定的售价与状态
  const lockedRows = await tx
    .select({ sg: storeGoods, g: goods })
    .from(storeGoods)
    .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
    .where(inArray(storeGoods.id, storeGoodsIds))
    .for("update", { of: [storeGoods] });

  const byId = new Map(lockedRows.map((r) => [r.sg.id, r]));

  // 二期配置数据：规格/选项组/选项。读的是下单瞬间的配置，写进快照后不随配置变化。
  const goodsIds = [...new Set(lockedRows.map((r) => r.g.id))];
  const allSkuIds = [...new Set(input.items.flatMap((i) => (i.skuId ? [i.skuId] : [])))];
  const allOptionIds = [...new Set(input.items.flatMap((i) => i.optionIds ?? []))];

  const [enabledSkuRows, referencedSkuRows, enabledGroupRows, optionJoins] = await Promise.all([
    goodsIds.length === 0
      ? Promise.resolve([])
      : tx
          .select()
          .from(goodsSkus)
          .where(and(inArray(goodsSkus.goodsId, goodsIds), eq(goodsSkus.status, "ENABLED"))),
    allSkuIds.length === 0
      ? Promise.resolve([])
      : tx.select().from(goodsSkus).where(inArray(goodsSkus.id, allSkuIds)),
    goodsIds.length === 0
      ? Promise.resolve([])
      : tx
          .select()
          .from(optionGroups)
          .where(and(inArray(optionGroups.goodsId, goodsIds), eq(optionGroups.status, "ENABLED"))),
    allOptionIds.length === 0
      ? Promise.resolve([])
      : tx
          .select({ opt: options, grp: optionGroups })
          .from(options)
          .innerJoin(optionGroups, eq(optionGroups.id, options.groupId))
          .where(inArray(options.id, allOptionIds)),
  ]);

  const enabledSkusByGoods = new Map<string, typeof enabledSkuRows>();
  for (const sku of enabledSkuRows) {
    const list = enabledSkusByGoods.get(sku.goodsId) ?? [];
    list.push(sku);
    enabledSkusByGoods.set(sku.goodsId, list);
  }
  const skuById = new Map(referencedSkuRows.map((s) => [s.id, s]));
  const optionJoinById = new Map(optionJoins.map((j) => [j.opt.id, j]));

  let total = 0;
  const itemRows: NewOrderItemRow[] = [];
  for (const [index, item] of input.items.entries()) {
    const found = byId.get(item.storeGoodsId);
    if (!found || found.sg.storeId !== input.storeId) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选商品不属于该门店", 400);
    }
    if (found.g.status === "DISABLED") {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `商品「${found.g.name}」已停用，不可下单`,
        400,
      );
    }
    if (found.sg.status === "SOLD_OUT") {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `商品「${found.g.name}」今日已沽清，暂不可下单`,
        400,
      );
    }
    if (found.sg.status !== "ON_SALE") {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `商品「${found.g.name}」当前不可售`,
        400,
      );
    }

    // ---- 规格校验：有启用 SKU 必选一个；无 SKU 不可指定 ----
    let skuAdjust = 0;
    let skuSnapshot: { id: string; name: string } | null = null;
    const skusForGoods = enabledSkusByGoods.get(found.g.id) ?? [];
    if (skusForGoods.length > 0) {
      if (!item.skuId) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `商品「${found.g.name}」须选择规格`,
          400,
        );
      }
      const sku = skuById.get(item.skuId);
      if (!sku || sku.goodsId !== found.g.id || sku.status !== "ENABLED") {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `规格不属于该商品或已停用`, 400);
      }
      skuAdjust = Number(sku.priceAdjust);
      skuSnapshot = { id: sku.id, name: sku.name };
    } else if (item.skuId) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `商品「${found.g.name}」无规格，不可指定规格`,
        400,
      );
    }

    // ---- 选项校验：归属/启用/去重/单选与必选规则 ----
    const selected = (item.optionIds ?? []).map((id) => {
      const joined = optionJoinById.get(id);
      if (!joined) throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `选项不存在`, 400);
      if (joined.grp.goodsId !== found.g.id) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `选项「${joined.opt.name}」不属于该商品`,
          400,
        );
      }
      if (joined.grp.status !== "ENABLED" || joined.opt.status !== "ENABLED") {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `选项「${joined.opt.name}」已停用`,
          400,
        );
      }
      return joined;
    });
    if (new Set(selected.map((s) => s.opt.id)).size !== selected.length) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `同一选项不可重复选择`, 400);
    }
    const byGroup = new Map<string, typeof selected>();
    for (const s of selected) {
      const list = byGroup.get(s.grp.id) ?? [];
      list.push(s);
      byGroup.set(s.grp.id, list);
    }
    for (const grp of enabledGroupRows.filter((g) => g.goodsId === found.g.id)) {
      const chosen = byGroup.get(grp.id) ?? [];
      if (grp.selectMode === "SINGLE" && chosen.length > 1) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `选项组「${grp.name}」为单选，最多选一项`,
          400,
        );
      }
      if (grp.required && chosen.length === 0) {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, `选项组「${grp.name}」为必选`, 400);
      }
    }
    const optionsAdjust = selected.reduce((sum, s) => sum + Number(s.opt.priceAdjust), 0);
    const modifiersSnapshot: ModifierSnapshot[] = selected.map((s) => ({
      groupId: s.grp.id,
      groupName: s.grp.name,
      optionId: s.opt.id,
      optionName: s.opt.name,
      priceAdjust: Number(s.opt.priceAdjust),
    }));

    // 行单价 = 门店基准价 + 规格差价 + Σ选项差价，服务端算，不信任前端金额
    const unitPrice = money(Number(found.sg.price) + skuAdjust + optionsAdjust);
    const pricingType = found.g.pricingType;
    let quantity = 1;
    let weight: number | null = null;
    let amount: number;

    if (pricingType === "WEIGHTED") {
      if (item.weight === undefined) {
        if (!actor.allowPendingWeight) {
          throw new BusinessError(
            ERROR_CODES.VALIDATION_FAILED,
            `商品「${found.g.name}」为称重商品，须录入重量`,
            400,
          );
        }
        // 顾客自助下单：顾客只选菜，不填重量/金额；订单先挂待称重（weight=null, lineAmount=0），
        // 员工在收银台/员工 App「录入称重」填写金额后回写，未录入前禁止收款。
        weight = null;
        amount = 0;
      } else {
        weight = item.weight;
        amount = money(unitPrice * weight);
      }
    } else {
      quantity = item.quantity ?? 1;
      if (item.weight !== undefined) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `商品「${found.g.name}」为计件商品，不按重量结算`,
          400,
        );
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
      skuId: skuSnapshot?.id ?? null, // 溯源，无外键
      skuName: skuSnapshot?.name ?? null, // 快照：规格名
      skuPriceAdjust: String(skuAdjust),
      modifiersSnapshot,
    });
  }

  // 加菜判定：同桌台会话已有更早订单 → 本单是「加菜单」（首单仍是普通后厨单）；
  // 外带单无会话恒为后厨单。加菜单只是模板/标题差异，路由与后厨拆分口径一致。
  const isAdditionalOrder = tableSessionId
    ? (
        await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.tableSessionId, tableSessionId))
          .limit(1)
      ).length > 0
    : false;

  // 等叫：显式 true/未传且当前桌已有未叫起单 → 等叫；显式 false → 本轮立即制作（不继承桌面等叫）
  let holdAt: Date | null = null;
  if (tableSessionId) {
    if (input.hold === true) {
      holdAt = now;
    } else if (input.hold !== false) {
      const held = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.tableSessionId, tableSessionId),
            inArray(orders.status, ["CREATED", "PAID", "PREPARING"]),
            isNotNull(orders.holdAt),
            isNull(orders.calledAt),
          ),
        )
        .limit(1);
      if (held.length > 0) holdAt = now;
    }
  }

  const orderRow = await orderRepo.insertInTx(tx, {
    orderNo: buildOrderNo(now, orderSeq),
    storeId: input.storeId,
    status: "CREATED",
    dineType: input.dineType,
    tableNo,
    tableSessionId,
    totalAmount: String(total),
    createdBy,
    source: actor.source,
    guestId: actor.guestId ?? null,
    memberId: actor.memberId ?? null,
    clientPlatform: actor.clientPlatform ?? null,
    clientRequestId: actor.clientRequestId ?? null,
    holdAt,
    calledAt: null,
    remark: input.remark ?? null,
  });

  const insertedItems = await orderRepo.insertItemsInTx(
    tx,
    itemRows.map((r) => ({ ...r, orderId: orderRow.id })),
  );

  // 出单时机（门店级开关，迁移 0024）：ON_ORDER=落单即出后厨单（正餐先吃后付，加菜单同样即时出单）；
  // ON_PAY=落单不打印，等收款成功时再由 payOrder 统一出后厨单 + 结账单。
  // 建单失败由 safeEnqueueBizTaskTx 包 savepoint 兜底：未配置后厨机/打印异常不阻断落单。
  const [storeSetting] = await tx
    .select({ kitchenPrintTiming: stores.kitchenPrintTiming })
    .from(stores)
    .where(eq(stores.id, input.storeId))
    .limit(1);
  let kitchenTaskNo: string | null = null;
  if (storeSetting?.kitchenPrintTiming === "ON_ORDER") {
    const kitchenPayloadSource = {
      orderNo: orderRow.orderNo,
      tableNo: orderRow.tableNo,
      remark: orderRow.remark,
      items: insertedItems,
      createdAt: orderRow.createdAt,
    };
    kitchenTaskNo = await safeEnqueueBizTaskTx(tx, {
      storeId: input.storeId,
      bizType: isAdditionalOrder ? PRINT_BIZ_TYPE.ADD : PRINT_BIZ_TYPE.KITCHEN,
      bizNo: orderRow.orderNo,
      payload: isAdditionalOrder
        ? buildAddPrintPayload(kitchenPayloadSource)
        : buildKitchenPrintPayload(kitchenPayloadSource),
      operatorId: createdBy,
      operatorName: actor.operatorName,
    });
  }
  // 压桌单：正餐「落单即出后厨单」门店的堂食单，落单时给桌台/前厅一张菜品核对单（前台机）；
  // 先付后吃门店落单即要求收款，不压桌（结账单即凭证）。开关关闭 / 未配置前台机时不建单，不阻断落单。
  let tableTaskNo: string | null = null;
  if (input.dineType === "DINE_IN" && storeSetting?.kitchenPrintTiming === "ON_ORDER") {
    tableTaskNo = await safeEnqueueBizTaskTx(tx, {
      storeId: input.storeId,
      bizType: PRINT_BIZ_TYPE.TABLE,
      bizNo: orderRow.orderNo,
      payload: buildTablePrintPayload({
        orderNo: orderRow.orderNo,
        tableNo: orderRow.tableNo,
        remark: orderRow.remark,
        items: insertedItems,
        createdAt: orderRow.createdAt,
      }),
      operatorId: createdBy,
      operatorName: actor.operatorName,
    });
  }
  return { orderRow, kitchenTaskNo, tableTaskNo };
}

/** 员工代客点单（POS/管理端）：数据范围校验 + 当前员工署名；复用下单事务核心。 */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export async function createOrder(input: CreateOrderInput): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  assertStoreInScope(scope, input.storeId);

  const operator = await currentOperator();
  const clientRequestId = input.clientRequestId?.trim() || null;
  // 幂等键（POST /orders）：同一门店内重复提交直接返回原订单，不重复落单/扣库存/出厨单。
  // 与顾客扫码下单（opId 写 orders.client_request_id）共用同一列与门店内唯一索引。
  if (clientRequestId) {
    const existing = await orderRepo.findByClientRequestId(input.storeId, clientRequestId);
    if (existing) return toOrder(existing, await orderRepo.listItems(existing.id));
  }
  let result: Awaited<ReturnType<typeof createOrderInTx>>;
  try {
    result = await db.transaction((tx) =>
      createOrderInTx(tx, input, {
        employeeId: operator.id,
        operatorName: operator.name,
        source: "STAFF",
        clientRequestId,
      }),
    );
  } catch (err) {
    // 并发重复提交：唯一索引 (store_id, client_request_id) 兜底，撞键即回读原单
    if (clientRequestId && isUniqueViolation(err)) {
      const existing = await orderRepo.findByClientRequestId(input.storeId, clientRequestId);
      if (existing) return toOrder(existing, await orderRepo.listItems(existing.id));
    }
    throw err;
  }

  // 事务已提交 → 有在线打印客户端则实时下发（Best-Effort，失败不影响已落单）
  if (result.kitchenTaskNo || result.tableTaskNo) await pushPendingToStore(input.storeId);
  const items = await orderRepo.listItems(result.orderRow.id);
  const created = toOrder(result.orderRow, items);
  // 出单时机决定 KDS 是否现在看到新单：
  // ON_ORDER 落单即出后厨单，未收款也要上屏；ON_PAY 先付后吃，收款后才推新单，避免未付款单出现在大屏。
  const kitchenTiming = await getKitchenPrintTiming(input.storeId);
  if (kitchenTiming !== "ON_PAY") pushKdsEvent(created, SOCKET_EVENTS.KDS_TICKET_NEW);
  // 桌台挂接订单即进入「出餐中」：通知其他员工端现场页即时重算桌卡与详情
  notifyStoreSessionChanged(created);
  notifyStoreTakeoutChanged(created);
  return created;
}

/** 订单列表（数据范围内）；详情通过 getOrder 单独取 */
export async function listOrders(
  query: ListOrdersQuery,
): Promise<{ list: Order[]; total: number }> {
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
  const [items, adjustmentsByOrder] = await Promise.all([
    orderRepo.listItems(id),
    adjustmentRepo.listByOrderIds([id]),
  ]);
  const adjustmentRows = adjustmentsByOrder.get(id) ?? [];
  const adjustmentItems = await adjustmentRepo.listItemsByAdjustmentIds(
    adjustmentRows.map((row) => row.id),
  );
  const adjustments = adjustmentRows.map((row) =>
    toOrderAdjustment(row, adjustmentItems.get(row.id)),
  );
  return toOrder(row, items, adjustments);
}

/**
 * 收款：唯一允许把订单置为 PAID 的入口。
 * 事务内锁订单 → 校验仍为 CREATED 且数据范围可写 → 服务端算找零 → 同条 UPDATE 写状态与审计字段。
 * 通用状态接口不接受 PAID，杜绝「已收款但查不到收款人」的脏订单。
 */
export async function payOrder(id: string, input: PayOrderInput): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  const paidBy = getContext().userId;
  if (!paidBy) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别收款员工", 401);
  }

  const result = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    const row = locked as OrderRow;
    assertStoreInScope(scope, row.storeId);

    // 日结闸门：按订单业务归属日（下单时的北京自然日）判断，与资金日报收录口径一致。
    // 跨日单（昨天下单今天收款）归属昨天，只受昨天的日结锁定约束；advisory lock 防并发漏判。
    await assertDayWritable(row.storeId, tx, beijingBizDate(row.createdAt));

    if (row.status !== "CREATED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${row.status}」不可收款，仅待收款订单可收款`,
        409,
      );
    }

    // 待称重拦截：顾客下单的称重菜在员工录入金额前 lineAmount=0，必须全部完成计价才能收款
    const existingItems = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.lineNo));
    const pendingWeightItem = existingItems.find(
      (item) =>
        item.pricingType === "WEIGHTED" &&
        item.voidedQuantity < item.quantity &&
        Number(item.lineAmount) - Number(item.voidedAmount) <= 0,
    );
    if (pendingWeightItem) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `称重菜「${pendingWeightItem.goodsName}」待员工录入称重金额，请先录入后再收款`,
        409,
      );
    }

    const [operator] = await tx
      .select({ name: employees.name })
      .from(employees)
      .where(eq(employees.id, paidBy))
      .limit(1);
    if (!operator) {
      throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "收款员工不存在或已注销", 401);
    }

    const total = Number(row.totalAmount);
    const received = money(input.receivedAmount);
    if (received < total) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        `实收金额不得低于订单金额 ¥${total.toFixed(2)}`,
        400,
      );
    }

    const updated = await orderRepo.payInTx(tx, id, {
      paidAt: new Date(),
      paymentMethod: input.paymentMethod,
      paidBy,
      paidByName: operator.name,
      receivedAmount: String(received),
      changeAmount: String(money(received - total)),
      // 现金没有渠道流水号：即使前端残留文本也不落库；非现金按去空白后的登记值落库（未登记为 null）
      channelTxnNo:
        input.paymentMethod === "CASH" ? null : (input.channelTxnNo?.trim() || null),
    });

    // 收款业务事件：同事务内按订单行扣减库存。库存是参考值，失败只回滚这一段、不影响收款。
    // 必须包 savepoint：库存扣减一旦抛库级错误，外层事务会进入 aborted 状态，
    // 后续建打印任务、最终 COMMIT 全部失效（COMMIT 对 aborted 事务实际是 ROLLBACK 且不报错，
    // 会出现「接口返回收款成功、库里订单仍是 CREATED」）。savepoint 让失败只回滚扣减本身。
    const lines = existingItems
      .filter((item) => item.goodsId)
      .map((item) => ({
        goodsId: item.goodsId!,
        quantity:
          item.pricingType === "WEIGHTED" && item.weight ? Number(item.weight) : item.quantity,
      }));
    // catch 必须在 tx.transaction 外侧：drizzle 只有在嵌套事务自行抛错时才执行
    // ROLLBACK TO SAVEPOINT；把 catch 写进回调里会 RELEASE SAVEPOINT，外层事务仍是 aborted。
    try {
      await tx.transaction(async (sp) => {
        await deductForOrderTx(sp as unknown as DbTx, {
          storeId: row.storeId,
          refId: id,
          operatorId: paidBy,
          operatorName: operator.name,
          lines,
        });
      });
    } catch (err) {
      pinoLogger.warn({ err, orderId: id }, "stock deduction event failed; payment kept");
    }

    // 业务事件：收款成功出结账单；后厨单按门店「出单时机」决定是否此时补出——
    // - ON_ORDER 门店：落单时已建过后厨单（按 bizNo 查重），这里不再重复出纸；
    //   若落单时未配置后厨机导致没建过任务，收款时补出一次（后厨确实没收到单）。
    // - ON_PAY 门店：落单未出纸，这里出后厨单 + 结账单（与 KDS 接单、库存扣减同一触发点）。
    const [storeRow] = await tx
      .select({ name: stores.name })
      .from(stores)
      .where(eq(stores.id, row.storeId))
      .limit(1);
    const printInput = {
      storeId: row.storeId,
      bizNo: row.orderNo,
      operatorId: paidBy,
      operatorName: operator.name,
    };
    // 后厨类去重同时认 KITCHEN 与 ADD（同会话加菜单落单时已按 ADD 出过纸）
    const kitchenAlreadyQueued = await hasKitchenTaskInTx(tx, {
      storeId: row.storeId,
      bizNo: row.orderNo,
    });
    // 未出过纸的补出也要区分加菜单：同桌台会话存在单号更早的订单 → ADD
    const isAdditionalAtPay = row.tableSessionId
      ? (
          await tx
            .select({ id: orders.id, orderNo: orders.orderNo })
            .from(orders)
            .where(eq(orders.tableSessionId, row.tableSessionId))
        ).some((o) => o.id !== row.id && o.orderNo < row.orderNo)
      : false;
    const kitchenTaskNo = kitchenAlreadyQueued
      ? null
      : await safeEnqueueBizTaskTx(tx, {
          ...printInput,
          bizType: isAdditionalAtPay ? PRINT_BIZ_TYPE.ADD : PRINT_BIZ_TYPE.KITCHEN,
          payload: isAdditionalAtPay
            ? buildAddPrintPayload({
                orderNo: row.orderNo,
                tableNo: row.tableNo,
                remark: row.remark,
                items: existingItems,
                createdAt: row.createdAt,
              })
            : buildKitchenPrintPayload({
                orderNo: row.orderNo,
                tableNo: row.tableNo,
                remark: row.remark,
                items: existingItems,
                createdAt: row.createdAt,
              }),
        });
    const receiptTaskNo = await safeEnqueueBizTaskTx(tx, {
      ...printInput,
      bizType: PRINT_BIZ_TYPE.RECEIPT,
      payload: buildReceiptPrintPayload({
        storeName: storeRow?.name ?? "门店",
        orderNo: row.orderNo,
        tableNo: row.tableNo,
        paidAt: updated!.paidAt ?? new Date(),
        paidByName: updated!.paidByName ?? operator.name,
        paymentMethod: input.paymentMethod,
        totalAmount: total,
        receivedAmount: received,
        changeAmount: money(received - total),
        remark: row.remark,
        items: existingItems,
      }),
    });
    return { updated: updated!, kitchenTaskNo, receiptTaskNo };
  });

  // 事务已提交 → 有在线打印客户端则实时下发（Best-Effort，失败不影响已成功的收款）
  if (result.kitchenTaskNo || result.receiptTaskNo)
    await pushPendingToStore(result.updated.storeId);

  const items = await orderRepo.listItems(id);
  const order = toOrder(result.updated, items);

  // 收款后推 KDS：先付后吃门店此时才出现新单；落单即出后厨单的门店推状态变更，避免重复“新单”噪音。
  const paidTiming = await getKitchenPrintTiming(order.storeId);
  pushKdsEvent(
    order,
    paidTiming === "ON_PAY" ? SOCKET_EVENTS.KDS_TICKET_NEW : SOCKET_EVENTS.KDS_TICKET_CHANGED,
  );
  notifyConsumerOrder(order);
  notifyStoreTakeoutChanged(order);
  return order;
}

/** 已收款订单状态：只有这些状态的订单存在收款流水，才谈得上补录渠道流水号 */
const PAID_ORDER_STATUSES: readonly OrderStatus[] = ["PAID", "PREPARING", "COMPLETED"];

/**
 * 补录渠道流水号（日结对账清单的闭环入口）：
 * - 仅已收款（PAID / PREPARING / COMPLETED）且为渠道收款（微信 / 支付宝 / 银行卡）的订单可补录；
 *   未收款单 409；现金 / 其他线下方式 400（它们本就不参与渠道对账，requiresChannelTxn 口径唯一）；
 * - 与收款 / 售后同一道日结闸门：按订单业务归属日（下单北京自然日）判断，已锁定 → 409；
 * - 事务内锁订单头串行化并发补录；trim 后的值与库中一致 → 幂等返回，不写库、不记日志；
 * - 真变更时写操作日志 CHANNEL_TXN_BACKFILL（before / after 只记流水号本身）。
 */
export async function backfillChannelTxnNo(
  id: string,
  input: BackfillChannelTxnInput,
): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  const operatorId = getContext().userId;
  if (!operatorId) {
    throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "无法识别操作员工", 401);
  }

  const nextValue = input.channelTxnNo.trim();

  const updatedRow = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    const row = locked as OrderRow;
    assertStoreInScope(scope, row.storeId);

    // 日结闸门：与收款 / 售后登记同口径（订单业务归属日 = 下单北京自然日）
    await assertDayWritable(row.storeId, tx, beijingBizDate(row.createdAt));

    if (!PAID_ORDER_STATUSES.includes(row.status as OrderStatus)) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${row.status}」未收款，不能补录渠道流水号`,
        409,
      );
    }
    const method = (row.paymentMethod ?? null) as PaymentMethod | null;
    if (!requiresChannelTxn(method)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "仅微信 / 支付宝 / 银行卡收款的订单需要登记渠道流水号（现金无需补录）",
        400,
      );
    }
    if (row.channelTxnNo === nextValue) return row;

    const [operator] = await tx
      .select({ name: employees.name })
      .from(employees)
      .where(eq(employees.id, operatorId))
      .limit(1);
    if (!operator) {
      throw new BusinessError(ERROR_CODES.UNAUTHORIZED, "操作员工不存在或已注销", 401);
    }

    const updated = await orderRepo.updateChannelTxnNoInTx(tx, id, nextValue);
    await recordOperationLogTx(tx, {
      storeId: row.storeId,
      action: "CHANNEL_TXN_BACKFILL",
      targetType: "ORDER",
      targetId: id,
      targetLabel: `订单 ${row.orderNo} 补录渠道流水号`,
      before: { channelTxnNo: row.channelTxnNo },
      after: { channelTxnNo: nextValue },
      reason: null,
      operatorId,
      operatorName: operator.name,
    });
    return updated ?? row;
  });

  const items = await orderRepo.listItems(id);
  return toOrder(updatedRow, items);
}

/** 门店出单时机；门店不存在时按默认 ON_ORDER 处理（与库表默认值一致） */
async function getKitchenPrintTiming(storeId: string): Promise<"ON_ORDER" | "ON_PAY"> {
  const [row] = await db
    .select({ timing: stores.kitchenPrintTiming })
    .from(stores)
    .where(eq(stores.id, storeId))
    .limit(1);
  return row?.timing === "ON_PAY" ? "ON_PAY" : "ON_ORDER";
}

/**
 * 把工单摘要推送到门店 Room（KDS 实时接单/状态流转）。
 * 推送是 Best-Effort：网关未初始化或广播异常都不能回滚已提交的业务事务。
 */
export function pushKdsEvent(
  order: Pick<Order, "id" | "storeId" | "status" | "orderNo">,
  event: typeof SOCKET_EVENTS.KDS_TICKET_NEW | typeof SOCKET_EVENTS.KDS_TICKET_CHANGED,
): void {
  // 各状态都推：CREATED 让落单即出后厨单的大屏及时上屏；CANCELLED（含全部退菜）
  // 让大屏立刻重取并下屏，不再等轮询。取数层会按门店出单时机与有效未上菜行自行过滤。
  try {
    emitToKdsStore(order.storeId, event, {
      storeId: order.storeId,
      orderId: order.id,
      orderNo: order.orderNo,
      status: order.status,
    });
  } catch {
    // 传输层失败静默：客户端仍有首次拉取 + 定期兜底，不因推送抖动影响业务。
  }
}

/**
 * 通知本店员工端：桌台订单/待上集合发生变化（下单/取消/退菜）。
 * App 现场页据此失效桌会话与桌台详情，桌台「出餐中/已上齐」状态即时重算。
 */
function notifyStoreSessionChanged(order: Pick<Order, "storeId" | "tableSessionId">): void {
  if (!order.tableSessionId) return;
  try {
    emitToStore(order.storeId, SOCKET_EVENTS.STORE_SESSION_UPDATED, {
      storeId: order.storeId,
      sessionId: order.tableSessionId,
      status: "OPEN",
    });
  } catch {
    // Best-Effort：推送失败不影响已提交的业务，客户端仍有轮询兜底
  }
}

/**
 * 外带单变更（落单/收款/状态流转/退菜/上菜）：外带不挂桌会话，单独用 STORE_TAKEOUT_UPDATED
 * 通知本店员工端，App 门店「现场」的外带区即时刷新，不把 null sessionId 塞进桌会话事件。
 */
function notifyStoreTakeoutChanged(
  order: Pick<Order, "id" | "orderNo" | "storeId" | "tableSessionId" | "dineType" | "status">,
): void {
  if (order.tableSessionId || order.dineType !== "TAKEOUT") return;
  try {
    emitToStore(order.storeId, SOCKET_EVENTS.STORE_TAKEOUT_UPDATED, {
      storeId: order.storeId,
      orderId: order.id,
      orderNo: order.orderNo,
      status: order.status,
    });
  } catch {
    // Best-Effort：推送失败不影响已提交的业务，客户端仍有轮询兜底
  }
}

/** 顾客端订单状态/金额变更推送（Best-Effort：仅作用户体验，前端仍有轮询兜底） */
function notifyConsumerOrder(order: Order): void {
  if (!order.tableSessionId) return;
  try {
    emitToConsumerSession(order.tableSessionId, SOCKET_EVENTS.CONSUMER_ORDER_UPDATED, {
      storeId: order.storeId,
      sessionId: order.tableSessionId,
      orderId: order.id,
      orderNo: order.orderNo,
      status: order.status,
    });
  } catch {
    // 推送失败不影响已提交的业务
  }
}

/**
 * 通用状态流转：仅 PREPARING / COMPLETED / CANCELLED，不含 PAID。
 * 读当前状态 → 校验守卫 → 写新状态 + 时间戳；行锁防并发。
 */
export async function updateOrderStatus(id: string, input: UpdateOrderStatusInput): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);

  const operator = await currentOperator();
  const result = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    const row = locked as OrderRow;
    assertStoreInScope(scope, row.storeId);

    const target = input.status;
    // 双保险：绕过 schema 直接调 service 的非 HTTP 入口也不能产出无审计的 PAID 订单。
    if ((target as string) === "PAID") {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "收款须走专用接口以记录支付方式与收款人",
        400,
      );
    }
    if (!ORDER_STATUS_TRANSITIONS[row.status as OrderStatus]?.includes(target)) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${row.status}」不可流转为「${target}」`,
        409,
      );
    }

    const now = new Date();
    let approver: { approverId: string; approverName: string } | null = null;
    if (target === "CANCELLED") {
      const items = await orderRepo.listItemsInTx(tx, id);
      // 防「先吃后退」：已有上桌的菜，整单取消也直接拒绝，只能先收款再走售后退菜/退款
      if (items.some((item) => item.servedAt)) {
        throw new BusinessError(
          ERROR_CODES.CONFLICT,
          "订单已有上菜，不能整单取消；请先收款，再走售后退菜/退款",
          409,
        );
      }
      const isManagementChannel = Boolean(
        getContext().permissions?.has(PERMISSIONS.ORDER_ADJUST_WRITE),
      );
      const reason = input.reason?.trim() ?? "";
      if (!isManagementChannel && reason.length < 2) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          "取消订单须填写原因（2-200 字）",
          400,
        );
      }
      // 已出后厨单（后厨已接单制作）的整单取消视同退菜，门店角色须经理 PIN 双人复核
      const kitchenQueued = await hasKitchenTaskInTx(tx, {
        storeId: row.storeId,
        bizNo: row.orderNo,
      });
      if (!isManagementChannel && kitchenQueued) {
        if (!input.approver) {
          throw new BusinessError(
            ERROR_CODES.FORBIDDEN,
            "已出厨单的订单取消须由经理输入复核 PIN 后方可提交",
            403,
          );
        }
        approver = await verifyFundReview(input.approver.employeeNo, input.approver.pin, operator.id);
      } else if (input.approver) {
        approver = await verifyFundReview(input.approver.employeeNo, input.approver.pin, operator.id);
      }
    }

    const patch: {
      status: OrderStatus;
      paidAt?: Date;
      preparingAt?: Date;
      completedAt?: Date;
      cancelledAt?: Date;
      cancelReason?: string | null;
    } = {
      status: target,
    };
    if (target === "PREPARING") patch.preparingAt = now;
    if (target === "COMPLETED") patch.completedAt = now;
    if (target === "CANCELLED") {
      patch.cancelledAt = now;
      // 取消原因随状态流转一并落库（审计留痕）；超管管理通道未传时为 null，不编造
      patch.cancelReason = input.reason?.trim() ?? null;
    }

    const updated = await orderRepo.updateStatusInTx(tx, id, patch);

    // 取消订单属对外可见的状态变化（且可能影响资金/库存口径）：同事务写审计。
    // 其它流转（接单/完成）只落 status 时间戳，不逐条流水，避免日志稀释成全接口流水。
    if (target === "CANCELLED") {
      await recordOperationLogTx(tx, {
        storeId: row.storeId,
        action: "ORDER_CANCEL",
        targetType: "ORDER",
        targetId: row.id,
        targetLabel: row.orderNo,
        before: { status: row.status },
        after: { status: "CANCELLED" },
        reason: input.reason?.trim() ?? null,
        operatorId: operator.id,
        operatorName: operator.name,
        approverId: approver?.approverId ?? null,
        approverName: approver?.approverName ?? null,
      });
    }
    return updated!;
  });

  const items = await orderRepo.listItems(id);
  const order = toOrder(result, items);

  // 事务已提交 → 广播状态变更给同店所有 KDS 大屏（多屏同步接单/完成）。
  pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  notifyStoreSessionChanged(order);
  notifyStoreTakeoutChanged(order);
  notifyConsumerOrder(order);
  return order;
}

/**
 * 员工录入称重菜金额（未收款订单）：
 * - 仅 CREATED 订单、且目标行为 WEIGHTED 未整行退掉的菜品可录入；金额必填 >0，重量选填；
 * - 金额直接作为 lineAmount（员工按实际称重结果填写，不强制按单价×重量折算）；
 * - 重量优先取输入值；未传时按 amount / unitPrice 折算保留 3 位小数，用于后厨/小票展示；
 * - 回写行后重算订单 totalAmount（Σ 有效行金额），写 ORDER_ITEM_WEIGH 操作日志，推送 KDS/桌台/顾客订单刷新。
 */
export async function updateOrderItemWeight(
  orderId: string,
  itemId: string,
  input: UpdateOrderItemWeightInput,
): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    const row = locked as OrderRow;
    assertStoreInScope(scope, row.storeId);
    await assertDayWritable(row.storeId, tx, beijingBizDate(row.createdAt));
    if (row.status !== "CREATED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${row.status}」不可录入称重金额，仅待收款订单可录入`,
        409,
      );
    }
    const items = await orderRepo.listItemsInTx(tx, orderId);
    const target = items.find((item) => item.id === itemId);
    if (!target) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单行不存在", 404);
    if (target.pricingType !== "WEIGHTED") {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "仅称重菜可录入称重金额", 400);
    }
    if (target.voidedQuantity >= target.quantity) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该菜品已全部退菜，不可录入称重金额", 409);
    }
    if (target.servedAt) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该菜品已上菜，不可再修改称重金额", 409);
    }
    if (
      target.weight !== null &&
      Number(target.weight) > 0 &&
      Number(target.lineAmount) - Number(target.voidedAmount) > 0
    ) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        "该称重菜已录入称重金额，不可重复修改；如需调整请先退菜后重新下单",
        409,
      );
    }

    const amount = money(input.amount);
    const unitPrice = Number(target.unitPrice);
    const weight =
      input.weight !== undefined
        ? Math.round((input.weight + Number.EPSILON) * 1000) / 1000
        : unitPrice > 0
          ? Math.round((amount / unitPrice + Number.EPSILON) * 1000) / 1000
          : null;

    const [updatedItem] = await tx
      .update(orderItems)
      .set({
        weight: weight === null ? null : String(weight),
        lineAmount: String(amount),
      })
      .where(eq(orderItems.id, itemId))
      .returning();
    if (!updatedItem) throw new Error("更新称重金额失败");

    const newTotal = money(
      items.reduce(
        (sum, item) =>
          sum +
          (item.id === itemId
            ? amount - Number(item.voidedAmount)
            : Number(item.lineAmount) - Number(item.voidedAmount)),
        0,
      ),
    );
    await orderRepo.updateTotalAmountInTx(tx, orderId, String(newTotal));

    await recordOperationLogTx(tx, {
      storeId: row.storeId,
      action: "ORDER_ITEM_WEIGH",
      targetType: "ORDER_ITEM",
      targetId: target.id,
      targetLabel: `${row.orderNo} ${target.goodsName}`.slice(0, 120),
      before: {
        weight: target.weight === null ? null : Number(target.weight),
        lineAmount: Number(target.lineAmount),
        orderTotal: Number(row.totalAmount),
      },
      after: {
        weight,
        lineAmount: amount,
        orderTotal: newTotal,
      },
      reason: "员工录入称重金额",
      operatorId: operator.id,
      operatorName: operator.name,
    });
  });

  const items = await orderRepo.listItems(orderId);
  const updatedRow = await orderRepo.findById(orderId);
  if (!updatedRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
  const order = toOrder(updatedRow, items);
  pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  notifyStoreSessionChanged(order);
  notifyStoreTakeoutChanged(order);
  notifyConsumerOrder(order);
  return order;
}

/**
 * 未收款订单行级退菜（划菜）：
 * - 仅 CREATED（待收款）订单可划菜：钱未收，直接减少应收；已收款订单退菜走售后退款（order_adjustments）。
 * - 风控：已上菜行禁止未收款退菜（防先吃后划退）；门店角色必须由不同经理输入工号+资金 PIN 双人复核。
 * - 行快照原值（quantity/lineAmount）永不改写，累计 voidedQuantity/voidedAmount；
 *   有效数量 = quantity - voidedQuantity，有效金额 = lineAmount - voidedAmount。
 * - 订单 total_amount 同步为有效应收（= Σ 有效行金额），收款/交班/销售报表读同一口径。
 * - 全部订单行退完时订单一并置 CANCELLED（原因「全部退菜：…」），避免留下 0 元待收款单。
 * - 同事务写操作日志 ORDER_ITEM_VOID；事务内锁订单头，与收款/取消/并发划菜串行。
 */
export async function voidOrderItem(
  orderId: string,
  itemId: string,
  input: VoidOrderItemInput,
): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  const result = await db.transaction(async (tx) => {
    const locked = await orderRepo.lockByIdInTx(tx, orderId);
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    const row = locked as OrderRow;
    assertStoreInScope(scope, row.storeId);
    await assertDayWritable(row.storeId, tx, beijingBizDate(row.createdAt));
    if (row.status !== "CREATED") {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `订单当前状态「${row.status}」不可划菜；已收款订单请走售后退菜（退款）`,
        409,
      );
    }

    const items = await orderRepo.listItemsInTx(tx, orderId);
    const target = items.find((item) => item.id === itemId);
    if (!target) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单行不存在", 404);

    // 防「先吃后退」：已上桌的菜不能走未收款划菜，必须先收款再走售后退菜/退款（同样双人复核）
    if (target.servedAt) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `「${target.goodsName}」已上菜，未收款阶段不可退菜；请先收款，再走售后退菜/退款`,
        409,
      );
    }

    // 退菜风控：门店角色无论数量多少都须经理双人复核（复核人不能与操作人本人相同）
    const isManagementChannel = Boolean(
      getContext().permissions?.has(PERMISSIONS.ORDER_ADJUST_WRITE),
    );
    let approver: { approverId: string; approverName: string } | null = null;
    if (!isManagementChannel) {
      if (!input.approver) {
        throw new BusinessError(
          ERROR_CODES.FORBIDDEN,
          "退菜须由经理输入复核 PIN 后方可提交",
          403,
        );
      }
      approver = await verifyFundReview(input.approver.employeeNo, input.approver.pin, operator.id);
    }

    const remainingQty = target.quantity - target.voidedQuantity;
    if (remainingQty <= 0) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        `「${target.goodsName}」已全部退菜，无可退数量`,
        409,
      );
    }
    let voidQty: number;
    if (target.pricingType === "WEIGHTED") {
      // 称重行 quantity 恒为 1、金额由重量决定：只支持整行退菜，不做部分折算
      if (input.quantity !== undefined && input.quantity !== remainingQty) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          `称重商品「${target.goodsName}」仅支持整行退菜`,
          400,
        );
      }
      voidQty = remainingQty;
    } else {
      voidQty = input.quantity ?? remainingQty;
      if (voidQty > remainingQty) {
        throw new BusinessError(
          ERROR_CODES.CONFLICT,
          `「${target.goodsName}」剩余可退 ${remainingQty} 份，不能退 ${voidQty} 份`,
          409,
        );
      }
    }

    const lineAmount = Number(target.lineAmount);
    const newVoidedQty = target.voidedQuantity + voidQty;
    // 退完全部数量时直接取剩余行金额，避免比例折算的四舍五入残差
    const newVoidedAmount =
      newVoidedQty >= target.quantity
        ? lineAmount
        : money((lineAmount * newVoidedQty) / target.quantity);
    const voidAmount = money(newVoidedAmount - Number(target.voidedAmount));
    const now = new Date();

    const updatedItem = await orderRepo.updateItemVoidInTx(tx, itemId, {
      voidedQuantity: newVoidedQty,
      voidedAmount: String(newVoidedAmount),
      voidReason: input.reason,
      voidedAt: now,
      voidedByName: operator.name,
    });

    const newTotal = money(
      items.reduce((sum, item) => {
        if (item.id === itemId) return sum + (lineAmount - newVoidedAmount);
        return sum + (Number(item.lineAmount) - Number(item.voidedAmount));
      }, 0),
    );
    let updatedOrder = await orderRepo.updateTotalAmountInTx(tx, orderId, String(newTotal));

    const allVoided = items.every((item) =>
      item.id === itemId ? newVoidedQty >= item.quantity : item.voidedQuantity >= item.quantity,
    );
    if (allVoided) {
      const cancelReason = `全部退菜：${input.reason}`.slice(0, 200);
      updatedOrder = await orderRepo.updateStatusInTx(tx, orderId, {
        status: "CANCELLED",
        cancelledAt: now,
        cancelReason,
      });
      await recordOperationLogTx(tx, {
        storeId: row.storeId,
        action: "ORDER_CANCEL",
        targetType: "ORDER",
        targetId: row.id,
        targetLabel: row.orderNo,
        before: { status: row.status },
        after: { status: "CANCELLED" },
        reason: cancelReason,
        operatorId: operator.id,
        operatorName: operator.name,
      });
    }

    await recordOperationLogTx(tx, {
      storeId: row.storeId,
      action: "ORDER_ITEM_VOID",
      targetType: "ORDER_ITEM",
      targetId: target.id,
      targetLabel: `${row.orderNo} ${target.goodsName}`.slice(0, 120),
      before: {
        quantity: target.quantity,
        voidedQuantity: target.voidedQuantity,
        voidedAmount: Number(target.voidedAmount),
        orderTotal: Number(row.totalAmount),
      },
      after: {
        quantity: target.quantity,
        voidedQuantity: newVoidedQty,
        voidedAmount: newVoidedAmount,
        voidedThisTime: voidQty,
        voidAmount,
        orderTotal: newTotal,
        ...(allVoided ? { orderStatus: "CANCELLED" } : {}),
      },
      reason: input.reason,
      operatorId: operator.id,
      operatorName: operator.name,
      approverId: approver?.approverId ?? null,
      approverName: approver?.approverName ?? null,
    });

    // 退菜单：给后厨档口出被退菜品（数量、原因、操作人）；开关关闭时入队函数返回 null
    const voidTaskNo = await safeEnqueueBizTaskTx(tx, {
      storeId: row.storeId,
      bizType: PRINT_BIZ_TYPE.VOID,
      bizNo: `${row.orderNo}-V${target.lineNo}-${newVoidedQty}-${now.getTime()}`,
      payload: buildVoidPrintPayload({
        orderNo: row.orderNo,
        tableNo: row.tableNo,
        voidedAt: now,
        voidedByName: operator.name,
        reason: input.reason,
        goodsId: target.goodsId,
        goodsName: target.goodsName,
        skuName: target.skuName,
        pricingType: target.pricingType,
        unit: target.unit,
        voidQuantity: voidQty,
        voidAmount,
        remainingAmount: newTotal,
        allVoided,
      }),
      operatorId: operator.id,
      operatorName: operator.name,
    });

    return {
      updatedOrder: updatedOrder!,
      updatedItem: updatedItem!,
      storeId: row.storeId,
      voidTaskNo,
    };
  });

  if (result.voidTaskNo) await pushPendingToStore(result.storeId);
  const items = await orderRepo.listItems(orderId);
  const order = toOrder(result.updatedOrder, items);
  // 划菜/全部退菜会改变桌台「待上」集合与 KDS：同步通知后厨大屏与员工端桌卡
  pushKdsEvent(order, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  notifyStoreSessionChanged(order);
  notifyStoreTakeoutChanged(order);
  notifyConsumerOrder(order);
  return order;
}

/**
 * 手动打印预结单（对账单）：未收款订单打在前台小票机，不收款、不开钱箱；可重复打印，不幂等去重。
 * 权限由路由层收口（收银写权限），这里校验门店范围、订单状态与开关/设备可用性。
 */
export async function printOrderPrecheck(id: string): Promise<{ taskNo: string }> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  const [orderRow] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  if (!orderRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
  assertStoreInScope(scope, orderRow.storeId);
  if (orderRow.status !== "CREATED") {
    throw new BusinessError(ERROR_CODES.CONFLICT, "仅待收款订单可打印预结单", 409);
  }

  const settings = await getPrintContentSettings(orderRow.storeId);
  if (!settings.precheckEnabled) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "门店已关闭预结单打印，请到管理端「打印模板」开启",
      400,
    );
  }
  const { list: printers } = await listPrinters({
    page: 1,
    pageSize: 50,
    storeId: orderRow.storeId,
    kind: "FRONT",
  });
  if (!printers.some((p) => p.kind === "FRONT" && p.status === "ENABLED")) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "本店未配置可用的前台小票打印机，无法打印预结单",
      400,
    );
  }

  const [storeRow] = await db
    .select({ name: stores.name })
    .from(stores)
    .where(eq(stores.id, orderRow.storeId))
    .limit(1);
  const items = await orderRepo.listItems(id);
  const taskNo = await db.transaction((tx) =>
    safeEnqueueBizTaskTx(tx, {
      storeId: orderRow.storeId,
      bizType: PRINT_BIZ_TYPE.PRECHECK,
      bizNo: `${orderRow.orderNo}-PRE-${Date.now()}`,
      payload: buildPrecheckPrintPayload({
        storeName: storeRow?.name ?? "门店",
        orderNo: orderRow.orderNo,
        tableNo: orderRow.tableNo,
        operatorName: operator.name,
        printedAt: new Date(),
        totalAmount: Number(orderRow.totalAmount),
        remark: orderRow.remark,
        items,
      }),
      operatorId: operator.id,
      operatorName: operator.name,
    }),
  );
  if (!taskNo) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "预结单入队失败，请稍后重试", 500);
  }
  await pushPendingToStore(orderRow.storeId);
  return { taskNo };
}

/**
 * 收银台补打单据（结账单 / 后厨单）：收银现场能力（路由层收银写权限），不依赖打印管理权限——
 * 顾客要票、漏单/没出纸时收银员直接重发一张，而不是跑店长工作台。
 *
 * 口径：
 * - 业务单号沿用原 orderNo（便于按单查任务）；每次都新建任务（新 task_no），不做「是否已打过」去重；
 * - 票面标注 isReprint（模板显示「补打」）且**不开钱箱**（补打没有发生收款动作）；
 * - 结账单仅已收款单（PAID/PREPARING/COMPLETED）；后厨单除已取消外都可（未收款单也出过后厨单）；
 * - 份数固定 1 份、打印内容按当前门店配置快照（与自动业务单同一入队函数）；
 * - 没有可用设备时明确报错（不能静默成功，收银员以为补打了）。
 */
export async function reprintOrderTicket(
  id: string,
  input: ReprintOrderTicketInput,
): Promise<{ taskNo: string }> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();

  const [orderRow] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  if (!orderRow) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
  assertStoreInScope(scope, orderRow.storeId);

  if (input.type === "RECEIPT") {
    if (orderRow.status === "CANCELLED") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "已取消订单不能补打结账单", 409);
    }
    if (orderRow.status === "CREATED" || !orderRow.paidAt) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        "未收款订单不能补打结账单，请使用预结单打印",
        409,
      );
    }
  } else if (orderRow.status === "CANCELLED") {
    throw new BusinessError(ERROR_CODES.CONFLICT, "已取消订单不能补打后厨单", 409);
  }

  const [storeRow] = await db
    .select({ name: stores.name })
    .from(stores)
    .where(eq(stores.id, orderRow.storeId))
    .limit(1);
  const items = await orderRepo.listItems(id);
  const payload =
    input.type === "RECEIPT"
      ? {
          ...buildReceiptPrintPayload({
            storeName: storeRow?.name ?? "门店",
            orderNo: orderRow.orderNo,
            tableNo: orderRow.tableNo,
            paidAt: orderRow.paidAt ?? orderRow.createdAt,
            paidByName: orderRow.paidByName,
            paymentMethod: orderRow.paymentMethod ?? "OTHER",
            totalAmount: Number(orderRow.totalAmount),
            receivedAmount: Number(orderRow.receivedAmount ?? orderRow.totalAmount),
            changeAmount: Number(orderRow.changeAmount ?? 0),
            remark: orderRow.remark,
            items,
          }),
          // 补打只是再出一张票面：不弹钱箱、票面标注「补打」
          openDrawer: false,
          isReprint: true,
        }
      : {
          ...buildKitchenPrintPayload({
            orderNo: orderRow.orderNo,
            tableNo: orderRow.tableNo,
            remark: orderRow.remark,
            items,
            createdAt: orderRow.createdAt,
          }),
          isReprint: true,
        };

  const taskNo = await db.transaction((tx) =>
    enqueueBizTaskTx(tx, {
      storeId: orderRow.storeId,
      bizType: input.type === "RECEIPT" ? PRINT_BIZ_TYPE.RECEIPT : PRINT_BIZ_TYPE.KITCHEN,
      bizNo: orderRow.orderNo,
      payload,
      copies: 1,
      reason: input.type === "RECEIPT" ? "前台补打结账单" : "前台补打后厨单",
      operatorId: operator.id,
      operatorName: operator.name,
    }),
  );
  if (!taskNo) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      input.type === "RECEIPT"
        ? "本店未配置可用的前台小票打印机，无法补打结账单"
        : "本店未配置可用的后厨打印机，无法补打后厨单",
      400,
    );
  }
  await pushPendingToStore(orderRow.storeId);
  return { taskNo };
}

/**
 * 外带单标记/撤销菜品已上（App 门店现场「外带」详情用）。
 * 外带单不挂桌会话，不能走 session 级接口；口径与桌台上菜一致：
 * - 仅外带单（dineType=TAKEOUT）；堂食单请走桌台会话接口以保持会话详情/桌态一致；
 * - 仅 CREATED / PAID / PREPARING 可改（已完成/已取消不允许）；
 * - 显式 itemIds 必须全部属于该单且未被整行退掉；并发加菜的新行不会被误标；
 * - 提交后推 KDS 变更与门店外带区刷新，返回最新订单详情（含行快照）。
 */
export async function setOrderItemsServed(
  orderId: string,
  input: SetServedItemsInput,
): Promise<Order> {
  const scope = await resolveStoreScope();
  requireWritable(scope);
  const operator = await currentOperator();
  const uniqueIds = [...new Set(input.itemIds)];
  if (uniqueIds.length === 0) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "请选择要标记的菜品", 400);
  }

  await db.transaction(async (tx) => {
    const locked = await orderRepo.lockByIdInTx(tx, orderId);
    if (!locked) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
    assertStoreInScope(scope, locked.storeId);
    if (locked.dineType !== "TAKEOUT") {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "堂食订单请在桌台详情标记上菜",
        400,
      );
    }
    if (!["CREATED", "PAID", "PREPARING"].includes(locked.status as string)) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        "订单当前状态不能修改上菜状态",
        409,
      );
    }
    const rows = await tx
      .select({
        id: orderItems.id,
        quantity: orderItems.quantity,
        voidedQuantity: orderItems.voidedQuantity,
      })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), inArray(orderItems.id, uniqueIds)));
    if (rows.length !== uniqueIds.length) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "部分菜品不属于该外带单或已不存在，请刷新后重试",
        400,
      );
    }
    for (const row of rows) {
      if (row.voidedQuantity >= row.quantity) {
        throw new BusinessError(ERROR_CODES.CONFLICT, "已退掉的菜不能标记上菜", 409);
      }
    }
    if (input.served) {
      await tx
        .update(orderItems)
        .set({
          servedAt: new Date(),
          servedBy: operator.id,
          servedByName: operator.name,
        })
        .where(and(inArray(orderItems.id, uniqueIds), isNull(orderItems.servedAt)));
    } else {
      await tx
        .update(orderItems)
        .set({ servedAt: null, servedBy: null, servedByName: null })
        .where(and(inArray(orderItems.id, uniqueIds), isNotNull(orderItems.servedAt)));
    }
  });

  const updated = await getOrder(orderId);
  pushKdsEvent(updated, SOCKET_EVENTS.KDS_TICKET_CHANGED);
  notifyStoreTakeoutChanged(updated);
  return updated;
}

/**
 * 标记/撤销桌会话内指定订单行的上菜状态（事务内调用；调用方已锁会话行并校验权限）。
 * - 只处理显式传入的 itemIds：并发加菜的新行不在列表里，绝不会被误标为已上；
 * - 已取消订单、整行已退的菜不可操作（整体拒绝，不做部分更新）；
 * - 已上再标已上 / 未上再撤销均幂等，不覆盖首次上菜时间。
 * 返回受影响订单 ID（用于事务提交后推送 KDS）。
 */
export async function setSessionItemsServedInTx(
  tx: DbTx,
  input: {
    sessionId: string;
    itemIds: string[];
    served: boolean;
    operatorId: string;
    operatorName: string;
  },
): Promise<string[]> {
  const uniqueIds = [...new Set(input.itemIds)];
  const rows = await tx
    .select({
      id: orderItems.id,
      orderId: orders.id,
      orderStatus: orders.status,
      holdAt: orders.holdAt,
      calledAt: orders.calledAt,
      quantity: orderItems.quantity,
      voidedQuantity: orderItems.voidedQuantity,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(eq(orders.tableSessionId, input.sessionId), inArray(orderItems.id, uniqueIds)));
  if (rows.length !== uniqueIds.length) {
    throw new BusinessError(
      ERROR_CODES.VALIDATION_FAILED,
      "部分菜品不属于本桌或已不存在，请刷新后重试",
      400,
    );
  }
  for (const row of rows) {
    if (row.orderStatus === "CANCELLED") {
      throw new BusinessError(ERROR_CODES.CONFLICT, "订单已取消，不能修改上菜状态", 409);
    }
    if (row.voidedQuantity >= row.quantity) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "已退掉的菜不能标记上菜", 409);
    }
    // 等叫且尚未叫起的单后厨还没制作：不能标记已上；撤销历史误标仍允许
    if (input.served && row.holdAt && !row.calledAt) {
      throw new BusinessError(
        ERROR_CODES.CONFLICT,
        "含等叫中订单，请先叫起再标记上菜",
        409,
      );
    }
  }
  if (input.served) {
    await tx
      .update(orderItems)
      .set({
        servedAt: new Date(),
        servedBy: input.operatorId,
        servedByName: input.operatorName,
      })
      .where(and(inArray(orderItems.id, uniqueIds), isNull(orderItems.servedAt)));
  } else {
    await tx
      .update(orderItems)
      .set({ servedAt: null, servedBy: null, servedByName: null })
      .where(and(inArray(orderItems.id, uniqueIds), isNotNull(orderItems.servedAt)));
  }
  return [...new Set(rows.map((row) => row.orderId))];
}

// ---------- 供 session 模块复用的会话订单视图（跨模块经 order.index 门面） ----------

export interface SessionOrderAggregate {
  orderCount: number;
  totalAmount: number;
  paidAmount: number;
  unpaidAmount: number;
  unpaidCount: number;
  serving: TableServingSummary;
}

const EMPTY_AGGREGATE: SessionOrderAggregate = {
  orderCount: 0,
  totalAmount: 0,
  paidAmount: 0,
  unpaidAmount: 0,
  unpaidCount: 0,
  serving: { state: "NONE", total: 0, served: 0, pending: 0 },
};

function toServingSummary(total: number, served: number, heldPending = 0): TableServingSummary {
  const pending = Math.max(0, total - served);
  // 待上菜全部来自等叫中的订单 → HELD（等叫），与 KDS 的桌台状态口径一致
  const state =
    total <= 0 ? "NONE" : pending <= 0 ? "SERVED" : heldPending >= pending ? "HELD" : "SERVING";
  return {
    state,
    total,
    served: Math.min(served, total),
    pending,
  };
}

/** 批量聚合多个会话的订单数/总额/已收/未收 + 出餐进度；空数组直接返回空 Map，不发查询 */
export async function aggregateOrdersBySessions(
  sessionIds: string[],
): Promise<Map<string, SessionOrderAggregate>> {
  if (sessionIds.length === 0) return new Map();
  const [money, serving] = await Promise.all([
    orderRepo.aggregateBySessions(sessionIds),
    orderRepo.aggregateServingBySessions(sessionIds),
  ]);
  const result = new Map<string, SessionOrderAggregate>();
  for (const id of sessionIds) {
    const base = money.get(id);
    const sv = serving.get(id);
    result.set(id, {
      ...(base ?? { orderCount: 0, totalAmount: 0, paidAmount: 0, unpaidAmount: 0, unpaidCount: 0 }),
      serving: toServingSummary(sv?.total ?? 0, sv?.served ?? 0, sv?.heldPending ?? 0),
    });
  }
  return result;
}

export function emptySessionAggregate(): SessionOrderAggregate {
  return { ...EMPTY_AGGREGATE };
}

/** 会话内订单（含行快照与售后调整），按时间升序；详情接口使用 */
export async function listOrdersBySession(sessionId: string): Promise<Order[]> {
  const rows = await orderRepo.listBySession(sessionId);
  if (rows.length === 0) return [];
  const orderIds = rows.map((r) => r.id);
  const [itemsByOrder, adjustmentsByOrder] = await Promise.all([
    orderRepo.listItemsByOrderIds(orderIds),
    adjustmentRepo.listByOrderIds(orderIds),
  ]);
  const adjustmentRows = orderIds.flatMap((id) => adjustmentsByOrder.get(id) ?? []);
  const adjustmentItems = await adjustmentRepo.listItemsByAdjustmentIds(
    adjustmentRows.map((row) => row.id),
  );
  const adjustmentsByOrderId = new Map<string, ReturnType<typeof toOrderAdjustment>[]>();
  for (const row of adjustmentRows) {
    const list = adjustmentsByOrderId.get(row.orderId) ?? [];
    list.push(toOrderAdjustment(row, adjustmentItems.get(row.id)));
    adjustmentsByOrderId.set(row.orderId, list);
  }
  return rows.map((row: OrderRow) =>
    toOrder(row, itemsByOrder.get(row.id), adjustmentsByOrderId.get(row.id)),
  );
}

/** 会话内未收款（CREATED）订单数：结账守卫使用，须在锁住会话行的事务内调用 */
export async function countUnpaidOrdersInTx(tx: DbTx, sessionId: string): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(orders)
    .where(and(eq(orders.tableSessionId, sessionId), eq(orders.status, "CREATED")));
  return row?.total ?? 0;
}

/**
 * 桌台等叫 / 叫起（事务内批量更新订单，订单级记录）：
 * - held=true：未叫起的待做单标记等叫（已等叫的保留原 holdAt）；已叫起/立即做的单重新等叫；
 * - held=false：把未叫起的等叫单全部叫起，写入 calledAt（KDS 从此重新计等待）。
 * 仅作用于 CREATED / PAID / PREPARING（未结账/制作中）订单。
 */
export async function setSessionKitchenHoldInTx(
  tx: DbTx,
  input: { sessionId: string; held: boolean; now: Date },
): Promise<Array<Pick<Order, "id" | "storeId" | "status" | "orderNo">>> {
  const activeStatuses = ["CREATED", "PAID", "PREPARING"];
  const returning = {
    id: orders.id,
    storeId: orders.storeId,
    status: orders.status,
    orderNo: orders.orderNo,
  };
  const rows = input.held
    ? await tx
        .update(orders)
        .set({ holdAt: input.now, calledAt: null, updatedAt: input.now })
        .where(
          and(
            eq(orders.tableSessionId, input.sessionId),
            inArray(orders.status, activeStatuses),
            or(isNull(orders.holdAt), isNotNull(orders.calledAt)),
          ),
        )
        .returning(returning)
    : await tx
        .update(orders)
        .set({ calledAt: input.now, updatedAt: input.now })
        .where(
          and(
            eq(orders.tableSessionId, input.sessionId),
            inArray(orders.status, activeStatuses),
            isNotNull(orders.holdAt),
            isNull(orders.calledAt),
          ),
        )
        .returning(returning);
  return rows.map((row) => ({ ...row, status: row.status as Order["status"] }));
}

/**
 * 结账收口：整桌结账后把该会话「已收款 / 制作中」的订单推进 COMPLETED。
 *
 * 为什么要这一步：KDS 取数是 CREATED / PAID / PREPARING，结账不清单就会让已结账的单
 * 一直以「已收款 · 等待 N 分钟」挂在大屏上（清台后才随会话状态消失）。结账即订单完成，
 * 这条链才算闭环：落单 → 收款 → 结账 → 出屏，且订单终态可被报表/售后正确识别。
 * 未收款单由调用方先拦（结账前必须收清），这里只处理可完成的两种状态。
 */
export async function completeSessionOrdersInTx(
  tx: DbTx,
  input: { sessionId: string; now: Date },
): Promise<Array<Pick<Order, "id" | "storeId" | "status" | "orderNo">>> {
  const rows = await tx
    .update(orders)
    .set({ status: "COMPLETED", completedAt: input.now, updatedAt: input.now })
    .where(
      and(
        eq(orders.tableSessionId, input.sessionId),
        inArray(orders.status, ["PAID", "PREPARING"]),
      ),
    )
    .returning({
      id: orders.id,
      storeId: orders.storeId,
      status: orders.status,
      orderNo: orders.orderNo,
    });
  return rows.map((row) => ({ ...row, status: row.status as Order["status"] }));
}

/**
 * 并台：把源会话的全部订单迁移到目标会话（含桌号快照）。
 * 菜随桌走：订单 table_no 更新为目标桌名，KDS 与后厨单看到的是实际上菜桌。
 */
export async function moveOrdersToSessionInTx(
  tx: DbTx,
  input: { fromSessionId: string; toSessionId: string; tableNo: string },
): Promise<number> {
  const updated = await tx
    .update(orders)
    .set({ tableSessionId: input.toSessionId, tableNo: input.tableNo, updatedAt: new Date() })
    .where(eq(orders.tableSessionId, input.fromSessionId))
    .returning({ id: orders.id });
  return updated.length;
}

/** 交班渠道汇总：时间窗内已收款订单按支付方式聚合（服务端算，不信任前端） */
export async function aggregatePaidOrdersByChannel(
  storeId: string,
  startedAt: Date,
  endedAt: Date,
): Promise<Array<{ method: string | null; count: number; amount: number; changeAmount: number }>> {
  return orderRepo.aggregatePaidByChannel(storeId, startedAt, endedAt);
}

/** 批量判断会话是否仍有有效（未取消）订单：幽灵会话释放使用 */
export async function listSessionIdsWithActiveOrders(sessionIds: string[]): Promise<string[]> {
  return orderRepo.listSessionIdsWithActiveOrders(sessionIds);
}
