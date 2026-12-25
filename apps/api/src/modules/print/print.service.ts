/**
 * print 业务逻辑：打印设备管理 + 打印任务状态机 + 人工确认/补打。
 *
 * 状态机（方案见 docs/design/2026-12-19-打印任务管理技术方案.md）：
 * - PENDING → SENT → PRINTED / UNKNOWN / FAILED，合法流转由 shared 的 canTransitionPrintTask 校验；
 * - L2 之前失败（FAILED_BEFORE_PRINT）回 PENDING 重试，超上限转 FAILED；
 * - L2 之后无回执（UNKNOWN_AFTER_SEND / 超时扫描）转 UNKNOWN，**绝不自动重试**；
 * - 结果未知/失败只能人工确认（resolve）或补打（reprint，新建任务）；
 * - 所有回执按 taskNo 幂等，终态任务重复回执直接返回当前状态。
 *
 * 权限：HTTP 入口路由层 requirePermission(printManagement) + service 数据范围双重校验；
 *       Socket 回执/下发由网关鉴权后传入 storeIds，service 不再读 ALS 身份。
 */
import {
  ERROR_CODES,
  PRINT_ACK_RESULT,
  PRINT_ACK_TIMEOUT_MS,
  PRINT_BIZ_ROUTING,
  PRINT_CONTENT_DEFAULTS,
  PRINT_PRINTER_KIND,
  PRINT_RESOLVE_DECISION,
  PRINT_TASK_STATUS,
  WRITE_SOURCE,
  canTransitionPrintTask,
  type CreatePrintTaskInput,
  type CreatePrinterInput,
  type ListPrintTasksQuery,
  type ListPrintersQuery,
  type PrintAckPayload,
  type PrintBizType,
  type PrintContentSettings,
  type PrintDispatchPayload,
  type PrintPrinter,
  type PrintRoutingRule,
  type PrintTask,
  type PrintTaskEvent,
  type PrintTaskStatus,
  type ResolveTaskInput,
  type UpdatePrintContentSettingsInput,
  type UpdatePrintRoutingInput,
  type UpdatePrinterInput,
  type WriteSource,
} from "@restaurant/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { currentWriteSource } from "../../core/auth/token-source.js";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { pinoLogger } from "../../core/middleware/logger.js";
import { db } from "../../infra/db/client.js";
import { employeeRepo } from "../employee/employee.repo.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { printTaskRepo, printerRepo } from "./print.repo.js";
import { categories, goods } from "../store/store.table.js";
import {
  printRoutingRules,
  printSettings,
  printTaskEvents,
  printTasks,
  printPrinters,
  type PrintPrinterRow,
  type PrintSettingsRow,
  type PrintTaskEventRow,
  type PrintTaskRow,
} from "./print.table.js";

/** 事务句柄类型：与 order/stock 模块同口径 */
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 终态判定（用显式比较，避免 Array.includes 的 TS 收窄问题） */
function isTerminal(status: PrintTaskStatus): boolean {
  return (
    status === PRINT_TASK_STATUS.PRINTED ||
    status === PRINT_TASK_STATUS.UNKNOWN ||
    status === PRINT_TASK_STATUS.FAILED
  );
}

// ---------- 通用工具 ----------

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

/** 单号 PT-YYYYMMDD-6位序号，DB 序列兜底全局唯一（与采购单号同口径，北京自然日）。 */
async function nextTaskNo(exec: Pick<typeof db, "execute"> = db): Promise<string> {
  const d = new Date(Date.now() + 8 * 3_600_000);
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const result = await exec.execute<{ seq: number }>(
    sql`select nextval('print_task_no_seq')::int as seq`,
  );
  const seq = (result as unknown as { rows: Array<{ seq: number }> }).rows[0]!.seq;
  return `PT-${ymd}-${String(seq).padStart(6, "0")}`;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toEvent(row: PrintTaskEventRow): PrintTaskEvent {
  return {
    id: row.id,
    fromStatus: (row.fromStatus as PrintTaskStatus | null) ?? null,
    toStatus: row.toStatus as PrintTaskStatus,
    reason: row.reason,
    actor: row.actor,
    source: row.source as PrintTaskEvent["source"],
    createdAt: row.createdAt.toISOString(),
  };
}

function toTask(
  row: PrintTaskRow,
  extra?: { storeName?: string; printerName?: string; events?: PrintTaskEvent[] },
): PrintTask {
  return {
    id: row.id,
    taskNo: row.taskNo,
    storeId: row.storeId,
    ...(extra?.storeName !== undefined ? { storeName: extra.storeName } : {}),
    printerId: row.printerId,
    ...(extra?.printerName !== undefined ? { printerName: extra.printerName } : {}),
    bizType: row.bizType as PrintTask["bizType"],
    bizNo: row.bizNo,
    templateId: row.templateId,
    payload: row.payload as Record<string, unknown>,
    status: row.status as PrintTaskStatus,
    attempt: row.attempt,
    retryCount: row.retryCount,
    rootTaskId: row.rootTaskId,
    lastError: row.lastError,
    dispatchedAt: iso(row.dispatchedAt),
    ackAt: iso(row.ackAt),
    printedAt: iso(row.printedAt),
    operatorName: row.operatorName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(extra?.events !== undefined ? { events: extra.events } : {}),
  };
}

function toPrinter(row: PrintPrinterRow, storeName?: string): PrintPrinter {
  return {
    id: row.id,
    storeId: row.storeId,
    ...(storeName !== undefined ? { storeName } : {}),
    code: row.code,
    name: row.name,
    kind: row.kind as PrintPrinter["kind"],
    host: row.host,
    port: row.port,
    profile: row.profile,
    clientId: row.clientId,
    status: row.status as PrintPrinter["status"],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

interface TransitionOpts {
  reason?: string;
  actor?: string;
  /** 来源端：缺省按当前请求上下文推导（HTTP 人工操作 = 对应端；无员工上下文 = system） */
  source?: WriteSource;
  patch?: Partial<typeof printTasks.$inferInsert>;
}

/**
 * 条件推进（CAS）：只有库里仍是读到的旧状态才更新并写审计，返回 null 表示已被并发路径推进。
 * 打印状态机的并发点：重复下发（补发 vs 实时推送）、重复回执、回执与超时扫描赛跑。
 * 不带状态条件就会双发同一张票，或把已 PRINTED 的任务覆写成 UNKNOWN。
 */
async function casTransitionTx(
  tx: DbTx,
  task: PrintTaskRow,
  to: PrintTaskStatus,
  opts: TransitionOpts = {},
): Promise<PrintTaskRow | null> {
  if (!canTransitionPrintTask(task.status as PrintTaskStatus, to)) {
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      `打印任务状态不允许从 ${task.status} 流转到 ${to}`,
      409,
    );
  }
  const [updated] = await tx
    .update(printTasks)
    .set({ status: to, updatedAt: new Date(), ...opts.patch })
    .where(and(eq(printTasks.id, task.id), eq(printTasks.status, task.status)))
    .returning();
  if (!updated) return null;
  await tx.insert(printTaskEvents).values({
    taskId: task.id,
    fromStatus: task.status,
    toStatus: to,
    reason: opts.reason ?? null,
    actor: opts.actor ?? null,
    source: opts.source ?? currentWriteSource(),
  });
  return updated;
}

/** 事务内推进状态 + 写审计；非法流转或并发状态已变一律抛 409（调用方需容忍并发时用 casTransitionTx）。 */
async function transitionTx(
  tx: DbTx,
  task: PrintTaskRow,
  to: PrintTaskStatus,
  opts: TransitionOpts = {},
): Promise<PrintTaskRow> {
  const updated = await casTransitionTx(tx, task, to, opts);
  if (!updated) {
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      `打印任务状态已变化（原状态 ${task.status}），请刷新后重试`,
      409,
    );
  }
  return updated;
}

// ---------- 打印设备 ----------

export async function listPrinters(
  query: ListPrintersQuery,
): Promise<{ list: PrintPrinter[]; total: number }> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  const { rows, total } = await printerRepo.list(scope.storeIds, query);
  return { list: rows.map((r) => toPrinter(r.printer, r.storeName)), total };
}

export async function createPrinter(input: CreatePrinterInput): Promise<PrintPrinter> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  if (await printerRepo.findByCode(input.storeId, input.code)) {
    throw new BusinessError(ERROR_CODES.CONFLICT, "该门店下设备编码已存在", 409);
  }
  const [row] = await db
    .insert(printPrinters)
    .values({
      storeId: input.storeId,
      code: input.code,
      name: input.name,
      kind: input.kind,
      host: input.host ?? null,
      port: input.port ?? null,
      profile: input.profile ?? null,
      clientId: input.clientId ?? null,
    })
    .returning();
  return toPrinter(row!);
}

export async function updatePrinter(input: UpdatePrinterInput): Promise<PrintPrinter> {
  const scope = await resolveStoreScope();
  const current = await printerRepo.findById(input.id);
  if (!current) throw new BusinessError(ERROR_CODES.NOT_FOUND, "打印设备不存在", 404);
  assertStoreInScope(scope, current.storeId);

  if (input.code && input.code !== current.code) {
    if (await printerRepo.findByCode(current.storeId, input.code)) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "该门店下设备编码已存在", 409);
    }
  }
  const { id, ...changes } = input;
  const [row] = await db
    .update(printPrinters)
    .set({
      ...changes,
      ...(changes.status !== undefined ? { status: changes.status } : {}),
      updatedAt: new Date(),
    })
    .where(eq(printPrinters.id, id))
    .returning();
  return toPrinter(row!);
}

// ---------- 打印内容（小票模板）配置 ----------

function toContentSettings(row: PrintSettingsRow | null | undefined): PrintContentSettings {
  if (!row) return { ...PRINT_CONTENT_DEFAULTS };
  return {
    headerNote: row.headerNote,
    receiptFooter: row.receiptFooter,
    kitchenFooter: row.kitchenFooter,
    receiptCopies: row.receiptCopies,
    kitchenCopies: row.kitchenCopies,
    addTicketEnabled: row.addTicketEnabled,
    voidTicketEnabled: row.voidTicketEnabled,
    precheckEnabled: row.precheckEnabled,
    tableTicketEnabled: row.tableTicketEnabled,
  };
}

/** 查门店打印内容配置：未保存过返回默认值（不落库） */
export async function getPrintContentSettings(
  storeId: string,
): Promise<PrintContentSettings & { storeId: string }> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const [row] = await db
    .select()
    .from(printSettings)
    .where(eq(printSettings.storeId, storeId))
    .limit(1);
  return { storeId, ...toContentSettings(row) };
}

/** 整份覆盖保存门店打印内容配置（upsert），仅影响之后新建的打印任务 */
export async function updatePrintContentSettings(
  input: UpdatePrintContentSettingsInput,
): Promise<PrintContentSettings & { storeId: string }> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const operator = await currentOperator();
  const values = {
    headerNote: input.headerNote.replace(/\r\n/g, "\n"),
    receiptFooter: input.receiptFooter,
    kitchenFooter: input.kitchenFooter,
    receiptCopies: input.receiptCopies,
    kitchenCopies: input.kitchenCopies,
    addTicketEnabled: input.addTicketEnabled,
    voidTicketEnabled: input.voidTicketEnabled,
    precheckEnabled: input.precheckEnabled,
    tableTicketEnabled: input.tableTicketEnabled,
  };
  const [row] = await db
    .insert(printSettings)
    .values({ storeId: input.storeId, ...values, updatedBy: operator.id })
    .onConflictDoUpdate({
      target: printSettings.storeId,
      set: { ...values, updatedAt: new Date(), updatedBy: operator.id },
    })
    .returning();
  return { storeId: input.storeId, ...toContentSettings(row) };
}

// ---------- 分厨路由规则（分类 / 单品 → 后厨档口打印机） ----------

/** 本店分厨路由规则（带打印机编码/名称、分类/单品名称，供管理端展示） */
export async function listPrintRouting(storeId: string): Promise<PrintRoutingRule[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, storeId);
  const rows = await db
    .select({
      rule: printRoutingRules,
      printerCode: printPrinters.code,
      printerName: printPrinters.name,
      categoryName: categories.name,
      goodsName: goods.name,
    })
    .from(printRoutingRules)
    .innerJoin(printPrinters, eq(printPrinters.id, printRoutingRules.printerId))
    .leftJoin(categories, eq(categories.id, printRoutingRules.categoryId))
    .leftJoin(goods, eq(goods.id, printRoutingRules.goodsId))
    .where(eq(printRoutingRules.storeId, storeId))
    .orderBy(asc(printRoutingRules.scope), asc(printRoutingRules.createdAt));
  return rows.map(({ rule, printerCode, printerName, categoryName, goodsName }) => ({
    id: rule.id,
    storeId: rule.storeId,
    scope: rule.scope as PrintRoutingRule["scope"],
    categoryId: rule.categoryId,
    goodsId: rule.goodsId,
    printerId: rule.printerId,
    printerCode,
    printerName,
    ...(categoryName ? { categoryName } : {}),
    ...(goodsName ? { goodsName } : {}),
    createdAt: rule.createdAt.toISOString(),
  }));
}

/** 整店覆盖保存分厨路由规则：只能绑本店 kind=KITCHEN 设备；同一分类/单品不可重复 */
export async function updatePrintRouting(
  input: UpdatePrintRoutingInput,
): Promise<PrintRoutingRule[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const seen = new Set<string>();
  for (const rule of input.rules) {
    const key = rule.scope === "CATEGORY" ? `C:${rule.categoryId}` : `G:${rule.goodsId}`;
    if (seen.has(key)) {
      throw new BusinessError(
        ERROR_CODES.VALIDATION_FAILED,
        "同一分类/单品只能绑定一台打印机",
        400,
      );
    }
    seen.add(key);
  }
  const printerIds = [...new Set(input.rules.map((r) => r.printerId))];
  if (printerIds.length > 0) {
    const rows = await db
      .select()
      .from(printPrinters)
      .where(and(eq(printPrinters.storeId, input.storeId), inArray(printPrinters.id, printerIds)));
    const byId = new Map(rows.map((p) => [p.id, p]));
    for (const rule of input.rules) {
      const printer = byId.get(rule.printerId);
      if (!printer) {
        throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选打印机不属于该门店", 400);
      }
      if (printer.kind !== PRINT_PRINTER_KIND.KITCHEN) {
        throw new BusinessError(
          ERROR_CODES.VALIDATION_FAILED,
          "分厨路由只能绑定「后厨厨单」类型的设备",
          400,
        );
      }
    }
  }
  const categoryIds = [
    ...new Set(input.rules.flatMap((r) => (r.scope === "CATEGORY" ? [r.categoryId] : []))),
  ];
  if (categoryIds.length > 0) {
    const rows = await db
      .select({ id: categories.id })
      .from(categories)
      .where(inArray(categories.id, categoryIds));
    if (rows.length !== categoryIds.length) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选分类不存在", 400);
    }
  }
  const goodsIds = [
    ...new Set(input.rules.flatMap((r) => (r.scope === "GOODS" ? [r.goodsId] : []))),
  ];
  if (goodsIds.length > 0) {
    const rows = await db.select({ id: goods.id }).from(goods).where(inArray(goods.id, goodsIds));
    if (rows.length !== goodsIds.length) {
      throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "所选商品不存在", 400);
    }
  }
  await db.transaction(async (tx) => {
    await tx.delete(printRoutingRules).where(eq(printRoutingRules.storeId, input.storeId));
    if (input.rules.length > 0) {
      await tx.insert(printRoutingRules).values(
        input.rules.map((rule) => ({
          storeId: input.storeId,
          scope: rule.scope,
          categoryId: rule.scope === "CATEGORY" ? rule.categoryId : null,
          goodsId: rule.scope === "GOODS" ? rule.goodsId : null,
          printerId: rule.printerId,
        })),
      );
    }
  });
  return listPrintRouting(input.storeId);
}

// ---------- 打印任务查询 ----------

export async function listTasks(
  query: ListPrintTasksQuery,
): Promise<{ list: PrintTask[]; total: number }> {
  const scope = await resolveStoreScope();
  if (query.storeId) assertStoreInScope(scope, query.storeId);
  if (scope.storeIds.length === 0) return { list: [], total: 0 };
  const { rows, total } = await printTaskRepo.list(scope.storeIds, query);
  return {
    list: rows.map((r) => toTask(r.task, { storeName: r.storeName, printerName: r.printerName })),
    total,
  };
}

export async function getTask(id: string): Promise<PrintTask> {
  const scope = await resolveStoreScope();
  const detail = await printTaskRepo.findDetail(id);
  if (!detail) throw new BusinessError(ERROR_CODES.NOT_FOUND, "打印任务不存在", 404);
  assertStoreInScope(scope, detail.task.storeId);
  const events = (await printTaskRepo.listEvents(id)).map(toEvent);
  return toTask(detail.task, {
    storeName: detail.storeName,
    printerName: detail.printerName,
    events,
  });
}

// ---------- 创建任务（业务事件 / 管理端均可调用） ----------

/**
 * 创建 PENDING 打印任务。业务事件（如结账）调用时应传 storeIds 明确的上下文；
 * HTTP 管理端调用时走 ALS 身份。printer 须属该门店且启用。
 */
export async function createPrintTask(
  input: CreatePrintTaskInput,
  opts: { operatorId?: string; operatorName?: string } = {},
): Promise<PrintTask> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);
  const printer = await printerRepo.findById(input.printerId);
  if (!printer || printer.storeId !== input.storeId) {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "打印机不属于该门店", 400);
  }
  if (printer.status !== "ENABLED") {
    throw new BusinessError(ERROR_CODES.VALIDATION_FAILED, "打印设备已停用", 400);
  }

  let operator =
    opts.operatorId && opts.operatorName ? { id: opts.operatorId, name: opts.operatorName } : null;
  if (!operator) operator = await currentOperator();

  const taskNo = await nextTaskNo();
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(printTasks)
      .values({
        taskNo,
        storeId: input.storeId,
        printerId: input.printerId,
        bizType: input.bizType,
        bizNo: input.bizNo,
        templateId: input.templateId,
        payload: input.payload,
        status: PRINT_TASK_STATUS.PENDING,
        operatorId: operator.id,
        operatorName: operator.name,
      })
      .returning();
    await tx.insert(printTaskEvents).values({
      taskId: created!.id,
      fromStatus: null,
      toStatus: PRINT_TASK_STATUS.PENDING,
      reason: "任务创建",
      actor: operator!.name,
      source: currentWriteSource(),
    });
    return created!;
  });
  return toTask(row);
}

// ---------- 业务事件钩子（下单 / 收款 / 交班等，同事务建单） ----------

export interface BizPrintTaskInput {
  storeId: string;
  bizType: PrintBizType;
  bizNo: string;
  payload: Record<string, unknown>;
  operatorId?: string | null;
  operatorName?: string | null;
  /**
   * 覆盖份数：自动业务单不传（按门店配置的份数出纸）；人工补打传 1（补打由操作人自己决定打几张，
   * 不跟随门店「结账单 2 份 / 后厨单 2 份」的默认配置）。
   */
  copies?: number;
  /** 任务事件审计原因：不传沿用「业务事件自动建单」，补打传「前台补打结账单」等说明 */
  reason?: string;
}

/**
 * 业务事件钩子：同事务创建 PENDING 打印任务，返回 taskNo（未建单返回 null）。
 * - 路由（设备类型 + 模板）读 shared 的 PRINT_BIZ_ROUTING，业务模块不硬编码模板名；
 * - 门店没有启用中的对应设备时返回 null——打印是可选能力，不阻断业务；
 * - 调用方应走 safeEnqueueBizTaskTx 包 savepoint，建单失败不影响业务事务。
 */
interface KitchenStationGroup {
  printer: PrintPrinterRow;
  items: unknown[];
  hasItems: boolean;
}

/**
 * 后厨档口拆分：按「单品规则 > 分类规则（沿分类树向上继承）> 默认后厨机（最早启用）」把 items 分到各档口打印机。
 * - 只考虑 ENABLED 的 KITCHEN 设备；规则指向的设备已停用/缺失时回退默认后厨机，绝不静默漏单；
 * - 没有任何启用后厨机返回空数组（调用方不建单）；items 为空时整单走默认后厨机。
 */
async function resolveKitchenStationGroups(
  tx: DbTx,
  storeId: string,
  payload: Record<string, unknown>,
): Promise<KitchenStationGroup[]> {
  const printers = await tx
    .select()
    .from(printPrinters)
    .where(
      and(
        eq(printPrinters.storeId, storeId),
        eq(printPrinters.kind, PRINT_PRINTER_KIND.KITCHEN),
        eq(printPrinters.status, "ENABLED"),
      ),
    )
    .orderBy(asc(printPrinters.createdAt), asc(printPrinters.id));
  if (printers.length === 0) return [];
  const defaultPrinter = printers[0]!;
  const printerById = new Map(printers.map((p) => [p.id, p]));
  const rawItems = Array.isArray(payload.items) ? (payload.items as unknown[]) : null;
  if (!rawItems || rawItems.length === 0) {
    return [{ printer: defaultPrinter, items: [], hasItems: false }];
  }

  const ruleRows = await tx
    .select()
    .from(printRoutingRules)
    .where(eq(printRoutingRules.storeId, storeId));
  if (ruleRows.length === 0) {
    return [{ printer: defaultPrinter, items: rawItems, hasItems: true }];
  }
  const goodsRule = new Map<string, string>();
  const categoryRule = new Map<string, string>();
  for (const rule of ruleRows) {
    // 规则指向停用/非后厨设备：忽略该规则，回退默认后厨机
    if (!printerById.has(rule.printerId)) continue;
    if (rule.scope === "GOODS" && rule.goodsId) goodsRule.set(rule.goodsId, rule.printerId);
    if (rule.scope === "CATEGORY" && rule.categoryId)
      categoryRule.set(rule.categoryId, rule.printerId);
  }
  if (goodsRule.size === 0 && categoryRule.size === 0) {
    return [{ printer: defaultPrinter, items: rawItems, hasItems: true }];
  }

  const goodsIds = [
    ...new Set(
      rawItems
        .map((item) =>
          item &&
          typeof item === "object" &&
          typeof (item as { goodsId?: unknown }).goodsId === "string"
            ? (item as { goodsId: string }).goodsId
            : null,
        )
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const goodsCategory = new Map<string, string | null>();
  if (goodsIds.length > 0) {
    const rows = await tx
      .select({ id: goods.id, categoryId: goods.categoryId })
      .from(goods)
      .where(inArray(goods.id, goodsIds));
    for (const row of rows) goodsCategory.set(row.id, row.categoryId);
  }
  const parentById = new Map<string, string | null>();
  if (categoryRule.size > 0) {
    const cats = await tx
      .select({ id: categories.id, parentId: categories.parentId })
      .from(categories);
    for (const cat of cats) parentById.set(cat.id, cat.parentId);
  }

  const resolvePrinterId = (item: unknown): string => {
    if (!item || typeof item !== "object") return defaultPrinter.id;
    const record = item as Record<string, unknown>;
    const goodsId = typeof record.goodsId === "string" ? record.goodsId : null;
    if (!goodsId) return defaultPrinter.id;
    const goodsPid = goodsRule.get(goodsId);
    if (goodsPid) return goodsPid;
    let categoryId = goodsCategory.get(goodsId) ?? null;
    if (!categoryId && typeof record.categoryId === "string") categoryId = record.categoryId;
    const visited = new Set<string>();
    while (categoryId && !visited.has(categoryId)) {
      visited.add(categoryId);
      const categoryPid = categoryRule.get(categoryId);
      if (categoryPid) return categoryPid;
      categoryId = parentById.get(categoryId) ?? null;
    }
    return defaultPrinter.id;
  };

  const grouped = new Map<string, unknown[]>();
  for (const item of rawItems) {
    const pid = resolvePrinterId(item);
    const list = grouped.get(pid) ?? [];
    list.push(item);
    grouped.set(pid, list);
  }
  return printers
    .filter((printer) => grouped.has(printer.id))
    .map((printer) => ({ printer, items: grouped.get(printer.id)!, hasItems: true }));
}

/**
 * 业务事件钩子：同事务创建 PENDING 打印任务，返回首个 taskNo（未建单返回 null）。
 * - 路由（设备类型 + 模板）读 shared 的 PRINT_BIZ_ROUTING，业务模块不硬编码模板名；
 * - 后厨类单据（KITCHEN / ADD / VOID）按分厨路由拆分到各档口打印机；
 * - 门店没有启用中的对应设备 / 开关关闭时返回 null——打印是可选能力，不阻断业务；
 * - 调用方应走 safeEnqueueBizTaskTx 包 savepoint，建单失败不影响业务事务。
 */
export async function enqueueBizTaskTx(tx: DbTx, input: BizPrintTaskInput): Promise<string | null> {
  if (!PRINT_BIZ_ROUTING[input.bizType]) return null;

  // 打印内容配置在入队时快照进 payload：改配置只影响之后新建的任务，历史/补打任务口径不变
  const [settingRow] = await tx
    .select()
    .from(printSettings)
    .where(eq(printSettings.storeId, input.storeId))
    .limit(1);
  const content = toContentSettings(settingRow);

  // 独立单据开关：加菜单关闭 → 仍按普通后厨单出纸（不静默漏单）；退菜单/预结单关闭 → 不建单
  let bizType: PrintBizType = input.bizType;
  if (bizType === "ADD" && !content.addTicketEnabled) bizType = "KITCHEN";
  if (bizType === "VOID" && !content.voidTicketEnabled) return null;
  if (bizType === "PRECHECK" && !content.precheckEnabled) return null;
  if (bizType === "TABLE" && !content.tableTicketEnabled) return null;
  const route = PRINT_BIZ_ROUTING[bizType]!;
  const payloadBase: Record<string, unknown> = { ...input.payload, printSettings: content };

  const groups: Array<{ printer: PrintPrinterRow; payload: Record<string, unknown> }> = [];
  if (route.printerKind === PRINT_PRINTER_KIND.KITCHEN) {
    const stationGroups = await resolveKitchenStationGroups(tx, input.storeId, payloadBase);
    for (const group of stationGroups) {
      groups.push({
        printer: group.printer,
        payload: group.hasItems ? { ...payloadBase, items: group.items } : payloadBase,
      });
    }
  } else {
    // 前台类设备多台同类型取最早启用的一台（确定性路由）
    const [printer] = await tx
      .select()
      .from(printPrinters)
      .where(
        and(
          eq(printPrinters.storeId, input.storeId),
          eq(printPrinters.kind, route.printerKind),
          eq(printPrinters.status, "ENABLED"),
        ),
      )
      .orderBy(asc(printPrinters.createdAt), asc(printPrinters.id))
      .limit(1);
    if (printer) groups.push({ printer, payload: payloadBase });
  }
  if (groups.length === 0) return null;

  // 份数只对自动业务单生效（手工建单/补打由操作人自己决定打几张，入参 copies 覆盖）；退菜单/预结单恒 1 份
  const copies =
    input.copies ??
    (bizType === "KITCHEN" || bizType === "ADD"
      ? content.kitchenCopies
      : bizType === "RECEIPT"
        ? content.receiptCopies
        : 1);

  let firstTaskNo: string | null = null;
  for (const group of groups) {
    for (let copy = 0; copy < copies; copy++) {
      // 开钱箱只挂第一联：结账单多份任务都带 openDrawer 会让钱箱被弹多次（「咔」两声）
      const payload =
        copy === 0 || group.payload.openDrawer !== true
          ? group.payload
          : { ...group.payload, openDrawer: false };
      const taskNo = await nextTaskNo(tx);
      const [created] = await tx
        .insert(printTasks)
        .values({
          taskNo,
          storeId: input.storeId,
          printerId: group.printer.id,
          bizType,
          bizNo: input.bizNo,
          templateId: route.templateId,
          payload,
          status: PRINT_TASK_STATUS.PENDING,
          operatorId: input.operatorId ?? null,
          operatorName: input.operatorName ?? null,
        })
        .returning();
      await tx.insert(printTaskEvents).values({
        taskId: created!.id,
        fromStatus: null,
        toStatus: PRINT_TASK_STATUS.PENDING,
        reason: input.reason
          ? copies > 1
            ? `${input.reason}（第 ${copy + 1}/${copies} 份）`
            : input.reason
          : copies > 1
            ? `业务事件自动建单（第 ${copy + 1}/${copies} 份）`
            : "业务事件自动建单",
        actor: input.operatorName ?? "system",
        // 员工在 POS 落单/收款触发 = 该端来源；顾客自助等无员工上下文 = system
        source: currentWriteSource(),
      });
      if (!firstTaskNo) firstTaskNo = created!.taskNo;
    }
  }
  return firstTaskNo;
}

/**
 * 该业务单是否已建过某类打印任务（任意状态）。
 * 供「出单时机」去重：落单已出后厨单的订单，收款时不再重复出厨单；门店中途切开关也不会双打。
 */
export async function hasBizTaskInTx(
  tx: DbTx,
  input: { storeId: string; bizType: PrintBizType; bizNo: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: printTasks.id })
    .from(printTasks)
    .where(
      and(
        eq(printTasks.storeId, input.storeId),
        eq(printTasks.bizType, input.bizType),
        eq(printTasks.bizNo, input.bizNo),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** 后厨类任务去重（后厨单 + 加菜单）：供收款补出后厨单时判断落单阶段是否已出过纸 */
export async function hasKitchenTaskInTx(
  tx: DbTx,
  input: { storeId: string; bizNo: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: printTasks.id })
    .from(printTasks)
    .where(
      and(
        eq(printTasks.storeId, input.storeId),
        eq(printTasks.bizNo, input.bizNo),
        inArray(printTasks.bizType, ["KITCHEN", "ADD"]),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** 业务事件钩子安全版：savepoint 包裹，建单失败只告警，绝不让业务事务回滚。 */
export async function safeEnqueueBizTaskTx(
  tx: DbTx,
  input: BizPrintTaskInput,
): Promise<string | null> {
  try {
    return await tx.transaction(async (sp) => enqueueBizTaskTx(sp as unknown as DbTx, input));
  } catch (err) {
    pinoLogger.warn(
      { err, bizType: input.bizType, bizNo: input.bizNo },
      "print hook failed; business event kept",
    );
    return null;
  }
}

// ---------- 下发（Socket 网关调用） ----------

/**
 * 取某门店 PENDING 任务并原子置 SENT，返回下发 payload。
 * 调用方（网关）拿到 payload 后 emit；若 emit 失败/无客户端，任务停在 SENT，
 * 由超时扫描转 UNKNOWN，绝不自动重投已下发任务。
 */
/**
 * 拉取本店 PENDING 任务并原子置 SENT，返回下发载荷。
 * @param printerCodes 仅下发这些编码的打印机任务（网关按在线客户端声明的可处理集合传入）。
 *   undefined 表示调用方未上报编码（兼容老客户端/直接调用），不过滤；
 *   空数组表示当前没有任何可处理设备，全部跳过（任务留 PENDING 等重连补发）。
 * 这是「同店多机不重复出纸」的源头闸门：没有客户端声明能打的打印机，绝不置 SENT。
 */
export async function dispatchPending(
  storeId: string,
  printerCodes?: readonly string[],
): Promise<PrintDispatchPayload[]> {
  const pending = await printTaskRepo.listPendingByStore(storeId);
  if (pending.length === 0) return [];
  const payloads: PrintDispatchPayload[] = [];
  await db.transaction(async (tx) => {
    for (const task of pending) {
      const printer = await tx
        .select()
        .from(printPrinters)
        .where(eq(printPrinters.id, task.printerId))
        .limit(1);
      if (!printer[0] || printer[0].status !== "ENABLED") continue;
      if (printerCodes !== undefined && !printerCodes.includes(printer[0].code)) continue;
      // CAS：与另一实例/并发补发抢同一 PENDING 时只有一个赢家，输家不拿到 payload（绝不双发同一张票）
      const moved = await casTransitionTx(tx, task, PRINT_TASK_STATUS.SENT, {
        reason: "下发门店",
        actor: "socket-gateway",
        source: WRITE_SOURCE.SYSTEM,
        patch: { dispatchedAt: new Date() },
      });
      if (!moved) continue;
      payloads.push({
        taskNo: task.taskNo,
        storeId: task.storeId,
        printerId: task.printerId,
        printerCode: printer[0].code,
        kind: printer[0].kind as PrintDispatchPayload["kind"],
        host: printer[0].host,
        port: printer[0].port,
        profile: printer[0].profile,
        templateId: task.templateId,
        data: task.payload as Record<string, unknown>,
        attempt: task.attempt,
      });
    }
  });
  return payloads;
}

// ---------- 回执（Socket 网关调用，按 taskNo 幂等） ----------

/** 查任务所属门店（网关用于回执越店校验） */
export async function findTaskStoreByTaskNo(taskNo: string): Promise<string | null> {
  const task = await printTaskRepo.findByTaskNo(taskNo);
  return task?.storeId ?? null;
}

/**
 * 处理门店回执。终态任务重复回执直接返回当前状态（幂等）；
 * 仅 SENT 状态接受回执。三种结果严格按"发出前后"边界处理。
 */
export async function handlePrintAck(payload: PrintAckPayload): Promise<PrintTask> {
  const task = await printTaskRepo.findByTaskNo(payload.taskNo);
  if (!task) throw new BusinessError(ERROR_CODES.NOT_FOUND, "打印任务不存在", 404);

  // 幂等：终态不再推进
  if (isTerminal(task.status as PrintTaskStatus)) {
    return toTask(task);
  }
  // 非 SENT（如仍 PENDING）不接受回执
  if (task.status !== PRINT_TASK_STATUS.SENT) {
    return toTask(task);
  }

  const result = payload.result;
  const updated = await db.transaction(async (tx) => {
    if (result === PRINT_ACK_RESULT.PRINTED) {
      return casTransitionTx(tx, task, PRINT_TASK_STATUS.PRINTED, {
        reason: payload.reason ?? "门店回执：已打印",
        actor: "desktop-ack",
        source: WRITE_SOURCE.SYSTEM,
        patch: { ackAt: new Date(), printedAt: new Date(), lastError: null },
      });
    }
    if (result === PRINT_ACK_RESULT.FAILED_BEFORE_PRINT) {
      // L2 之前失败：未超上限回 PENDING 自动重试；达上限转 FAILED 交人工
      if (task.retryCount < task.maxRetry) {
        return casTransitionTx(tx, task, PRINT_TASK_STATUS.PENDING, {
          reason: payload.reason ?? "发出前失败，自动重试",
          actor: "desktop-ack",
          source: WRITE_SOURCE.SYSTEM,
          patch: {
            retryCount: task.retryCount + 1,
            lastError: payload.reason ?? null,
            dispatchedAt: null,
          },
        });
      }
      return casTransitionTx(tx, task, PRINT_TASK_STATUS.FAILED, {
        reason: payload.reason ?? "重试次数耗尽",
        actor: "desktop-ack",
        source: WRITE_SOURCE.SYSTEM,
        patch: { ackAt: new Date(), lastError: payload.reason ?? "重试次数耗尽" },
      });
    }
    // UNKNOWN_AFTER_SEND：数据已发出，无回执，禁止自动重试
    return casTransitionTx(tx, task, PRINT_TASK_STATUS.UNKNOWN, {
      reason: payload.reason ?? "数据已发出但无出纸回执，转人工确认",
      actor: "desktop-ack",
      source: WRITE_SOURCE.SYSTEM,
      patch: { ackAt: new Date(), lastError: payload.reason ?? null },
    });
  });
  // null = 并发回执 / 超时扫描已先推进状态：以库里最新状态为准返回（终态幂等）
  if (!updated) {
    const latest = await printTaskRepo.findByTaskNo(payload.taskNo);
    if (latest) return toTask(latest);
    return toTask(task);
  }
  return toTask(updated);
}

// ---------- 超时扫描（定时任务 / 手动触发） ----------

/**
 * SENT 超过 PRINT_ACK_TIMEOUT_MS 且无回执 → UNKNOWN（终态，禁止自动重试）。
 * 由定时器调用；返回转为未知的任务号，便于告警。
 */
export async function markStaleSentAsUnknown(): Promise<string[]> {
  const before = new Date(Date.now() - PRINT_ACK_TIMEOUT_MS);
  const stale = await printTaskRepo.listStaleSent(before);
  const changed: string[] = [];
  await db.transaction(async (tx) => {
    for (const task of stale) {
      // CAS：若回执恰好在扫描窗口内到达并已推进为 PRINTED/PENDING，则跳过，绝不覆写
      const moved = await casTransitionTx(tx, task, PRINT_TASK_STATUS.UNKNOWN, {
        reason: "下发后超时无回执，转人工确认（禁止自动重试）",
        actor: "timeout-scanner",
        source: WRITE_SOURCE.SYSTEM,
        patch: { lastError: "下发后超时无回执" },
      });
      if (!moved) continue;
      changed.push(task.taskNo);
    }
  });
  if (changed.length > 0) {
    pinoLogger.warn({ count: changed.length }, "print tasks marked UNKNOWN by timeout scanner");
  }
  return changed;
}

// ---------- 人工确认 / 补打 ----------

/** 人工确认结果未知任务：UNKNOWN → PRINTED / FAILED，说明必填。 */
export async function resolveTask(id: string, input: ResolveTaskInput): Promise<PrintTask> {
  const scope = await resolveStoreScope();
  const operator = await currentOperator();
  const task = await printTaskRepo.findById(id);
  if (!task) throw new BusinessError(ERROR_CODES.NOT_FOUND, "打印任务不存在", 404);
  assertStoreInScope(scope, task.storeId);
  if (task.status !== PRINT_TASK_STATUS.UNKNOWN) {
    throw new BusinessError(ERROR_CODES.CONFLICT, "仅结果未知的任务可人工确认", 409);
  }

  const to =
    input.decision === PRINT_RESOLVE_DECISION.PRINTED
      ? PRINT_TASK_STATUS.PRINTED
      : PRINT_TASK_STATUS.FAILED;
  const updated = await db.transaction(async (tx) => {
    return transitionTx(tx, task, to, {
      reason: `人工确认：${input.note}`,
      actor: operator.name,
      patch:
        to === PRINT_TASK_STATUS.PRINTED
          ? { printedAt: new Date(), ackAt: new Date(), lastError: null }
          : { lastError: input.note },
    });
  });
  return toTask(updated);
}

/**
 * 补打：源任务须为 UNKNOWN/FAILED，生成新任务（新 task_no、attempt+1、root_task_id 链接），
 * 而非复用 task_no——客户端按 task_no 本地去重，复用会被判为重复而拒绝打印。
 */
export async function reprintTask(
  id: string,
  input: { note?: string },
  opts: { operatorId?: string; operatorName?: string } = {},
): Promise<PrintTask> {
  const scope = await resolveStoreScope();
  let operator =
    opts.operatorId && opts.operatorName ? { id: opts.operatorId, name: opts.operatorName } : null;
  if (!operator) operator = await currentOperator();

  const source = await printTaskRepo.findById(id);
  if (!source) throw new BusinessError(ERROR_CODES.NOT_FOUND, "打印任务不存在", 404);
  assertStoreInScope(scope, source.storeId);
  const sourceStatus = source.status as PrintTaskStatus;
  if (sourceStatus !== PRINT_TASK_STATUS.UNKNOWN && sourceStatus !== PRINT_TASK_STATUS.FAILED) {
    throw new BusinessError(ERROR_CODES.CONFLICT, "仅结果未知或失败的任务可补打", 409);
  }

  const taskNo = await nextTaskNo();
  const rootTaskId = source.rootTaskId ?? source.id;
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(printTasks)
      .values({
        taskNo,
        storeId: source.storeId,
        printerId: source.printerId,
        bizType: source.bizType,
        bizNo: source.bizNo,
        templateId: source.templateId,
        payload: source.payload,
        status: PRINT_TASK_STATUS.PENDING,
        attempt: source.attempt + 1,
        rootTaskId,
        operatorId: operator!.id,
        operatorName: operator!.name,
      })
      .returning();
    await tx.insert(printTaskEvents).values({
      taskId: created!.id,
      fromStatus: null,
      toStatus: PRINT_TASK_STATUS.PENDING,
      reason: `补打自 ${source.taskNo}${input.note ? `：${input.note}` : ""}`,
      actor: operator!.name,
      source: currentWriteSource(),
    });
    // 源任务也留一条补打去向审计
    await tx.insert(printTaskEvents).values({
      taskId: source.id,
      fromStatus: source.status,
      toStatus: source.status,
      reason: `已发起补打，新任务 ${taskNo}`,
      actor: operator!.name,
      source: currentWriteSource(),
    });
    return created!;
  });
  return toTask(row);
}
