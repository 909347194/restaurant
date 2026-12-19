/** cash-shift 数据访问：交班记录（时间窗重叠校验 + 列表按结束时间倒序）。 */
import { and, desc, eq, gt, gte, lt, lte, type SQL } from "drizzle-orm";
import { db } from "../../infra/db/client.js";
import {
  cashShiftReports,
  type CashShiftReportRow,
  type NewCashShiftReportRow,
} from "./cash-shift.table.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const cashShiftRepo = {
  async findById(id: string): Promise<CashShiftReportRow | null> {
    const [row] = await db.select().from(cashShiftReports).where(eq(cashShiftReports.id, id)).limit(1);
    return row ?? null;
  },

  /** 同店时间窗重叠的交班记录：交接班时间段不应重叠，避免同一笔收款被两份交班重复统计 */
  async findOverlappingInTx(
    tx: Tx,
    storeId: string,
    startedAt: Date,
    endedAt: Date,
  ): Promise<CashShiftReportRow | null> {
    const [row] = await tx
      .select()
      .from(cashShiftReports)
      .where(
        and(
          eq(cashShiftReports.storeId, storeId),
          // 半开区间重叠判定：existing.started_at < new.ended_at AND existing.ended_at > new.started_at
          // 首尾相接（上一班结束 = 下一班开始）不算重叠
          gt(cashShiftReports.endedAt, startedAt),
          lt(cashShiftReports.startedAt, endedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async insertInTx(tx: Tx, values: NewCashShiftReportRow): Promise<CashShiftReportRow> {
    const [row] = await tx.insert(cashShiftReports).values(values).returning();
    if (!row) throw new Error("创建交班记录失败");
    return row;
  },

  async list(storeId: string, from?: Date, to?: Date): Promise<CashShiftReportRow[]> {
    const conditions: SQL[] = [eq(cashShiftReports.storeId, storeId)];
    if (from) conditions.push(gte(cashShiftReports.endedAt, from));
    if (to) conditions.push(lte(cashShiftReports.endedAt, to));
    return db
      .select()
      .from(cashShiftReports)
      .where(and(...conditions))
      .orderBy(desc(cashShiftReports.endedAt));
  },
};
