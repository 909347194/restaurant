/**
 * operation-log 数据访问：查询列表（按 data scope 过滤）与单条。
 * 写操作统一走 operation-log.recorder.ts（业务事务内记录）。
 */
import { and, count, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import type { ListOperationLogsQuery } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import { operationLogs, type OperationLogRow } from "./operation-log.table.js";

export const operationLogRepo = {
  async list(
    storeIds: string[],
    includeHq: boolean,
    query: ListOperationLogsQuery,
  ): Promise<{ rows: Array<{ log: OperationLogRow; storeName: string | null }>; total: number }> {
    // 数据范围：门店级范围（storeIds）+ 总部级日志（store_id 为空，仅跨店视角可见）。
    // 指定 storeId 时只查该店（过滤到具体门店，不混入总部级日志）。
    let scopeCond;
    if (query.storeId) {
      scopeCond = eq(operationLogs.storeId, query.storeId);
    } else if (includeHq) {
      scopeCond = storeIds.length > 0
        ? or(inArray(operationLogs.storeId, storeIds), isNull(operationLogs.storeId))!
        : isNull(operationLogs.storeId);
    } else {
      scopeCond = inArray(operationLogs.storeId, storeIds);
    }
    const conditions = [scopeCond];
    if (query.action) conditions.push(eq(operationLogs.action, query.action));
    if (query.targetType) conditions.push(eq(operationLogs.targetType, query.targetType));
    if (query.targetId) conditions.push(eq(operationLogs.targetId, query.targetId));
    if (query.source) conditions.push(eq(operationLogs.source, query.source));
    if (query.from) conditions.push(gte(operationLogs.createdAt, new Date(`${query.from}T00:00:00+08:00`)));
    if (query.to) conditions.push(lte(operationLogs.createdAt, new Date(`${query.to}T23:59:59.999+08:00`)));
    const where = and(...conditions)!;

    const rows = await db
      .select({ log: operationLogs, storeName: stores.name })
      .from(operationLogs)
      .leftJoin(stores, eq(stores.id, operationLogs.storeId))
      .where(where)
      .orderBy(desc(operationLogs.createdAt), desc(operationLogs.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);

    const [totalRow] = await db
      .select({ total: count() })
      .from(operationLogs)
      .where(where);

    return { rows, total: Number(totalRow?.total ?? 0) };
  },
};
