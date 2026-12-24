/**
 * KDS 业务逻辑：按门店拉待做工单，读订单行快照。
 * 不引入新领域表——KDS 是订单数据的消费视图。设计见 docs/design/2026-12-19-KDS后厨设计.md。
 */
import { eq, inArray } from "drizzle-orm";
import {
  DEFAULT_KDS_CONFIG,
  ERROR_CODES,
  type KdsConfig,
  type KdsTicket,
  type KdsTicketStatus,
  type KdsRotateOrder,
} from "@restaurant/shared";
import { getContext } from "../../core/context/als.js";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import { tableSessions } from "../session/table-session.table.js";
import { stores } from "../store/store.table.js";
import { assertStoreInScope, resolveStoreScope } from "../store/store.scope.js";
import { toOrder, toOrderItem } from "../order/order.mapper.js";
import { orderRepo } from "../order/order.repo.js";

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
  assertNotEmbedOtherStore(input.storeId);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);

  const statuses = input.statuses?.length
    ? input.statuses
    : (await isKitchenOnOrder(input.storeId))
      ? (["CREATED", "PAID", "PREPARING"] as const)
      : (["PAID", "PREPARING"] as const);

  const rows = await orderRepo.listByStatuses(input.storeId, statuses);
  if (rows.length === 0) return [];

  const sessionIds = [
    ...new Set(rows.map((row) => row.tableSessionId).filter((id): id is string => Boolean(id))),
  ];
  const sessionRows = sessionIds.length
    ? await db
        .select({ id: tableSessions.id, partySize: tableSessions.partySize })
        .from(tableSessions)
        .where(inArray(tableSessions.id, sessionIds))
    : [];
  const partySizeBySession = new Map(sessionRows.map((row) => [row.id, row.partySize]));

  const itemsMap = await orderRepo.listItemsByOrderIds(rows.map((r) => r.id));
  return rows.map((row) => {
    const base = toOrder(row);
    // 返回该单全部行快照（含 servedAt）：大屏保留已上菜并置灰划线，不隐藏；整单全上时查询层已排除
    return {
      ...base,
      partySize: row.tableSessionId ? (partySizeBySession.get(row.tableSessionId) ?? null) : null,
      items: (itemsMap.get(row.id) ?? []).map(toOrderItem),
    };
  });
}

/**
 * 大屏展示配置（门店级）：数据范围校验与工单一致。
 * 门店行缺失时回退默认值（自动轮换 5 秒 / 先到先做 / 显示等待时长），不让大屏因配置读不到而空白。
 */
export async function getKdsConfig(input: { storeId: string }): Promise<KdsConfig> {
  assertNotEmbedOtherStore(input.storeId);
  const scope = await resolveStoreScope();
  assertStoreInScope(scope, input.storeId);

  const [row] = await db
    .select({
      autoRotate: stores.kdsAutoRotate,
      rotateSeconds: stores.kdsRotateSeconds,
      rotateOrder: stores.kdsRotateOrder,
      showWaitTime: stores.kdsShowWaitTime,
    })
    .from(stores)
    .where(eq(stores.id, input.storeId))
    .limit(1);
  if (!row) return { ...DEFAULT_KDS_CONFIG };
  return {
    autoRotate: row.autoRotate,
    rotateSeconds: row.rotateSeconds,
    rotateOrder: row.rotateOrder as KdsRotateOrder,
    showWaitTime: row.showWaitTime,
  };
}

/**
 * 内嵌看板令牌锁死单一门店：即使员工所属组织节点下有多家门店，也只能读票据绑定的那家。
 * 普通员工/管理端请求没有 kdsEmbedStoreId，直接放行。
 */
function assertNotEmbedOtherStore(storeId: string): void {
  const lockedStoreId = getContext().kdsEmbedStoreId;
  if (lockedStoreId && storeId !== lockedStoreId) {
    throw new BusinessError(ERROR_CODES.FORBIDDEN, "后厨看板仅可查看当前门店", 403);
  }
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
