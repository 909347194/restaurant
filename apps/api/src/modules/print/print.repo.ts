/**
 * print 数据访问：打印设备 / 打印任务 / 状态流转审计。
 * 与 stock 保持一致：只放 service 实际使用的读方法；所有写操作都在 service 事务内用 tx 完成，
 * 避免「repo 写方法脱离事务被调用」的隐患与无人调用的死代码。
 * 业务数据一律带 store_id，由 service 传入范围后的 storeIds 强制过滤。
 */
import { and, asc, count, desc, eq, inArray, lt } from "drizzle-orm";
import type { ListPrintTasksQuery, ListPrintersQuery } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import {
  printPrinters,
  printTaskEvents,
  printTasks,
  type PrintPrinterRow,
  type PrintTaskEventRow,
  type PrintTaskRow,
} from "./print.table.js";

// ---------- 打印设备 ----------

export const printerRepo = {
  async findById(id: string): Promise<PrintPrinterRow | null> {
    const [row] = await db.select().from(printPrinters).where(eq(printPrinters.id, id)).limit(1);
    return row ?? null;
  },

  /** 按 (storeId, code) 查重 */
  async findByCode(storeId: string, code: string): Promise<PrintPrinterRow | null> {
    const [row] = await db
      .select()
      .from(printPrinters)
      .where(and(eq(printPrinters.storeId, storeId), eq(printPrinters.code, code)))
      .limit(1);
    return row ?? null;
  },

  /** 列表：按范围 storeIds 过滤（必传；空集合调用方直接返回空）。 */
  async list(
    storeIds: string[],
    query: ListPrintersQuery,
  ): Promise<{ rows: Array<{ printer: PrintPrinterRow; storeName: string }>; total: number }> {
    const conditions = [inArray(printPrinters.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(printPrinters.storeId, query.storeId));
    if (query.kind) conditions.push(eq(printPrinters.kind, query.kind));
    const where = and(...conditions)!;

    const rows = await db
      .select({ printer: printPrinters, storeName: stores.name })
      .from(printPrinters)
      .innerJoin(stores, eq(stores.id, printPrinters.storeId))
      .where(where)
      .orderBy(desc(printPrinters.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(printPrinters).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },
};

// ---------- 打印任务 ----------

export const printTaskRepo = {
  async findById(id: string): Promise<PrintTaskRow | null> {
    const [row] = await db.select().from(printTasks).where(eq(printTasks.id, id)).limit(1);
    return row ?? null;
  },

  /** 按 taskNo 查（Socket 回执按 taskNo 定位，幂等入口） */
  async findByTaskNo(taskNo: string): Promise<PrintTaskRow | null> {
    const [row] = await db.select().from(printTasks).where(eq(printTasks.taskNo, taskNo)).limit(1);
    return row ?? null;
  },

  /** 任务详情：join 门店/打印机展示名称 */
  async findDetail(id: string): Promise<
    | {
        task: PrintTaskRow;
        storeName: string;
        printerName: string;
      }
    | null
  > {
    const [row] = await db
      .select({
        task: printTasks,
        storeName: stores.name,
        printerName: printPrinters.name,
      })
      .from(printTasks)
      .innerJoin(stores, eq(stores.id, printTasks.storeId))
      .innerJoin(printPrinters, eq(printPrinters.id, printTasks.printerId))
      .where(eq(printTasks.id, id))
      .limit(1);
    return row ?? null;
  },

  /** 任务列表：按范围 storeIds 过滤，可选状态/业务单号筛选。 */
  async list(
    storeIds: string[],
    query: ListPrintTasksQuery,
  ): Promise<{ rows: Array<{ task: PrintTaskRow; storeName: string; printerName: string }>; total: number }> {
    const conditions = [inArray(printTasks.storeId, storeIds)];
    if (query.storeId) conditions.push(eq(printTasks.storeId, query.storeId));
    if (query.status) conditions.push(eq(printTasks.status, query.status));
    if (query.bizNo) conditions.push(eq(printTasks.bizNo, query.bizNo));
    const where = and(...conditions)!;

    const rows = await db
      .select({
        task: printTasks,
        storeName: stores.name,
        printerName: printPrinters.name,
      })
      .from(printTasks)
      .innerJoin(stores, eq(stores.id, printTasks.storeId))
      .innerJoin(printPrinters, eq(printPrinters.id, printTasks.printerId))
      .where(where)
      .orderBy(desc(printTasks.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const [totalRow] = await db.select({ total: count() }).from(printTasks).where(where);
    return { rows, total: totalRow?.total ?? 0 };
  },

  /** 某门店待下发的 PENDING 任务（重连补发只补这些），按创建时间升序。 */
  async listPendingByStore(storeId: string): Promise<PrintTaskRow[]> {
    return db
      .select()
      .from(printTasks)
      .where(and(eq(printTasks.storeId, storeId), eq(printTasks.status, "PENDING")))
      .orderBy(asc(printTasks.createdAt));
  },

  /** SENT 超时任务（dispatched_at < before 且无回执），供超时扫描转 UNKNOWN。 */
  async listStaleSent(before: Date): Promise<PrintTaskRow[]> {
    return db
      .select()
      .from(printTasks)
      .where(
        and(
          eq(printTasks.status, "SENT"),
          lt(printTasks.dispatchedAt, before),
        ),
      )
      .orderBy(asc(printTasks.dispatchedAt));
  },

  /** 状态流转审计（详情时间线） */
  async listEvents(taskId: string): Promise<PrintTaskEventRow[]> {
    return db
      .select()
      .from(printTaskEvents)
      .where(eq(printTaskEvents.taskId, taskId))
      .orderBy(asc(printTaskEvents.createdAt));
  },
};
