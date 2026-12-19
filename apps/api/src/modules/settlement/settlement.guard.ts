/**
 * 日结写入守卫：收款 / 售后登记在各自事务内调用，防止向已 LOCKED 的业务日写入。
 * 独立成文件避免 order / order-adjustment 依赖 settlement.service（后者依赖 report 形成环）。
 * 事务内 SELECT ... FOR UPDATE 锁定日结行：锁定/反结与收款并发时串行，杜绝漏判。
 */
import { and, eq, sql } from "drizzle-orm";
import { ERROR_CODES, SETTLEMENT_STATUS, beijingBizDate } from "@restaurant/shared";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { dailySettlements } from "./settlement.table.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * 取日结日的排他锁（事务级，随事务提交/回滚自动释放）。
 * 让「锁定/反结」与「收款/售后写入」在同一 (门店, 业务日) 上串行——
 * SELECT ... FOR UPDATE 在日结行尚不存在时不产生任何锁，无法阻止并发锁定插队，
 * 因此用 advisory lock 兜住这个 TOCTOU 窗口。key 由 (storeId, bizDate) 哈希得到。
 */
export async function lockSettlementDay(
  tx: DbTx,
  storeId: string,
  bizDate: string,
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${storeId + "|" + bizDate}))`);
}

/**
 * 断言门店某业务日可写入。bizDate 必须是写入影响到的**业务归属日**
 * （收款=订单下单日，售后=登记日），与资金日报按 created_at 收录的口径一致，
 * 不能用「操作当下日」——否则跨日单会漏判，把钱塞进已锁定的报表行。
 * - 无日结行 → 未锁定，放行；
 * - status=OPEN → 放行；
 * - status=LOCKED → 抛 409。
 */
export async function assertDayWritable(
  storeId: string,
  tx: DbTx,
  bizDate: string = beijingBizDate(),
): Promise<void> {
  await lockSettlementDay(tx, storeId, bizDate);
  const rows = await tx
    .select({ status: dailySettlements.status })
    .from(dailySettlements)
    .where(
      and(
        eq(dailySettlements.storeId, storeId),
        eq(dailySettlements.bizDate, bizDate),
      ),
    )
    .limit(1);
  if (rows[0]?.status === SETTLEMENT_STATUS.LOCKED) {
    throw new BusinessError(
      ERROR_CODES.CONFLICT,
      `该门店 ${bizDate} 已完成日结锁定，不可再收款或登记售后；如需写入请先反结`,
      409,
    );
  }
}
