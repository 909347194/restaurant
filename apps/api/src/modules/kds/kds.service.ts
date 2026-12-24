/**
 * KDS 业务逻辑：按门店拉待做工单，读订单行快照。
 * 不引入新领域表——KDS 是订单数据的消费视图。设计见 docs/design/2026-12-19-KDS后厨设计.md。
 */
import { eq } from "drizzle-orm";
import { type KdsTicketStatus, type Order, type OrderItem } from "@restaurant/shared";
import { db } from "../../infra/db/client.js";
import { stores } from "../store/store.table.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { toOrder, toOrderItem } from "../order/order.mapper.js";
import { orderRepo } from "../order/order.repo.js";

/** 工单：订单头 + 订单行快照（复用 Order schema，前端直接消费） */
export interface KdsTicket extends Order {
  items: OrderItem[];
}

/**
 * 工单列表：门店必填且须在数据范围内；按门店出单时机决定取哪些状态。
 *
 * - 落单即出后厨单（`ON_ORDER`，正餐先吃后付）：后厨在订单还是 `CREATED` 时就已经拿到纸单，
 *   大屏必须同步显示，否则屏幕空白、而灶上已经在做；
 * - 收款后出后厨单（`ON_PAY`，快餐先付后吃）：`CREATED` 还没进后厨，不能上屏，
 *   否则出现"没付钱的单也在做"。
 *
 * 按创建时间升序（先来先做），一次查完订单头 + 批量取行，避免 N+1。
 */
export async function listTickets(input: {
  storeId: string;
  statuses?: readonly KdsTicketStatus[];
}): Promise<KdsTicket[]> {
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);

  const statuses = input.statuses?.length
    ? input.statuses
    : (await isKitchenOnOrder(input.storeId))
      ? (["CREATED", "PAID", "PREPARING"] as const)
      : (["PAID", "PREPARING"] as const);

  const rows = await orderRepo.listByStatuses(input.storeId, statuses);
  if (rows.length === 0) return [];

  const itemsMap = await orderRepo.listItemsByOrderIds(rows.map((r) => r.id));
  return rows.map((row) => {
    const base = toOrder(row);
    return { ...base, items: (itemsMap.get(row.id) ?? []).map(toOrderItem) };
  });
}

/** 门店出单时机是否为「落单即出后厨单」；门店不存在时按先付后吃保守处理 */
async function isKitchenOnOrder(storeId: string): Promise<boolean> {
  const [row] = await db
    .select({ timing: stores.kitchenPrintTiming })
    .from(stores)
    .where(eq(stores.id, storeId))
    .limit(1);
  return row?.timing === "ON_ORDER";
}
