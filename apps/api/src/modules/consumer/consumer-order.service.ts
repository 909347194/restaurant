/**
 * 顾客提交订单：
 * - 把当前桌共享购物车整单提交为一笔订单（挂桌会话，source 按会话令牌 channel 推导，created_by=null）；
 * - 幂等：opId 写 orders.client_request_id（门店内唯一），重复提交返回原订单，不重复扣/不重复打印；
 * - 并发：事务内锁桌会话行，与员工收款/结账/清台/reopen 串行；提交成功后清空购物车并版本 +1；
 * - 落单复用订单核心 createOrderInTx（定价/规格/选项/沽清/称重/出单时机一套规则）；
 * - 提交后推送：打印任务（ON_ORDER 已入队）、顾客端购物车/订单/会话事件、门店员工端新单提醒。
 */
import {
  consumerOrderSourceForChannel,
  ERROR_CODES,
  SELF_SERVICE_NAME,
  SOCKET_EVENTS,
  STORE_CONSUMER_SETTINGS_DEFAULTS,
  type ConsumerSubmitOrderInput,
  type ConsumerSubmitOrderResult,
  type CreateOrderItemInput,
} from "@restaurant/shared";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { BusinessError } from "../../core/errors/business.error.js";
import { db } from "../../infra/db/client.js";
import {
  emitConsumerOrderCreatedToStaff,
  emitToConsumerSession,
  pushPendingToStore,
} from "../../infra/socket/socket.gateway.js";
import { createOrderInTx, pushKdsEvent } from "../order/order.index.js";
import { categories, goods, storeGoods } from "../store/store.table.js";
import { orderRepo } from "../order/order.repo.js";
import { sessionRepo } from "../session/table-session.repo.js";
import { tableSessions } from "../session/table-session.table.js";
import { requireGuestContext } from "./consumer.auth.js";
import { sessionCartItems, sessionCarts, storeConsumerSettings } from "./consumer.table.js";
import { buildConsumerSession } from "./consumer.service.js";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

function normalizeOptionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string"))].sort();
}

async function buildResultByOrderId(orderId: string): Promise<ConsumerSubmitOrderResult> {
  const orderRow = await orderRepo.findById(orderId);
  if (!orderRow || !orderRow.tableSessionId) {
    throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
  }
  const session = await buildConsumerSession(orderRow.tableSessionId);
  const order = session.orders.find((o) => o.orderId === orderId);
  if (!order) throw new BusinessError(ERROR_CODES.NOT_FOUND, "订单不存在", 404);
  return { order, session };
}

/** 游客提交当前桌购物车 */
export async function submitConsumerOrder(
  input: ConsumerSubmitOrderInput,
): Promise<ConsumerSubmitOrderResult> {
  const guest = requireGuestContext();
  // 来源只由服务端按令牌推导：代客（有 staffId）→STAFF；H5→CUSTOMER_QR；小程序渠道→CUSTOMER_MINI
  const orderSource = guest.staff ? "STAFF" : consumerOrderSourceForChannel(guest.channel);

  // 快速幂等路径：同 opId 已成功落单，直接返回原订单
  const existingQuick = await orderRepo.findByClientRequestId(guest.storeId, input.opId);
  if (existingQuick) {
    if (existingQuick.tableSessionId !== guest.sessionId) {
      throw new BusinessError(ERROR_CODES.CONFLICT, "提交标识冲突，请刷新购物车后重试", 409);
    }
    return buildResultByOrderId(existingQuick.id);
  }

  let txResult: { orderId: string; kitchenTaskNo: string | null; alreadyExisted: boolean };
  try {
    txResult = await db.transaction(async (tx) => {
      // 1) 锁桌会话：与同会话并发提交、员工收款/结账/清台/reopen 串行
      const [session] = await tx
        .select()
        .from(tableSessions)
        .where(eq(tableSessions.id, guest.sessionId))
        .for("update");
      if (!session || session.storeId !== guest.storeId) {
        throw new BusinessError(
          ERROR_CODES.UNAUTHORIZED,
          "桌台会话不存在或已失效，请重新扫码",
          401,
        );
      }
      if (session.status !== "OPEN") {
        throw new BusinessError(
          ERROR_CODES.SESSION_NOT_OPEN,
          session.status === "SETTLED"
            ? "本桌已结账，暂不能继续下单；如需加菜请联系服务员"
            : "本次用餐已结束，请重新扫码",
          409,
        );
      }
      const [settingsRow] = await tx
        .select()
        .from(storeConsumerSettings)
        .where(eq(storeConsumerSettings.storeId, guest.storeId))
        .limit(1);
      // 未配置门店按默认值处理（默认总开关关闭、默认未暂停），与购物车写锁同一口径
      const orderingEnabled =
        settingsRow?.orderingEnabled ?? STORE_CONSUMER_SETTINGS_DEFAULTS.orderingEnabled;
      const acceptingOrders =
        settingsRow?.acceptingOrders ?? STORE_CONSUMER_SETTINGS_DEFAULTS.acceptingOrders;
      // 代客模式免「顾客扫码点单」总开关（员工在桌边代点），但仍尊重「暂停接单」
      if (!orderingEnabled && !guest.staff) {
        throw new BusinessError(
          ERROR_CODES.CONSUMER_ORDERING_DISABLED,
          "本店暂未开放扫码点单，请联系服务员",
          409,
        );
      }
      if (!acceptingOrders) {
        throw new BusinessError(
          ERROR_CODES.CONSUMER_ORDERING_PAUSED,
          "本店暂时停止接单，请稍后再试",
          409,
        );
      }

      // 2) 锁内再次查幂等键（覆盖并发重复提交）
      const existingInTx = await orderRepo.findByClientRequestId(guest.storeId, input.opId);
      if (existingInTx) {
        if (existingInTx.tableSessionId !== guest.sessionId) {
          throw new BusinessError(ERROR_CODES.CONFLICT, "提交标识冲突，请刷新购物车后重试", 409);
        }
        return { orderId: existingInTx.id, kitchenTaskNo: null, alreadyExisted: true };
      }

      // 3) 锁购物车并读行（空车拒绝）
      await tx
        .insert(sessionCarts)
        .values({ sessionId: guest.sessionId, storeId: guest.storeId, version: 0 })
        .onConflictDoNothing();
      const [cart] = await tx
        .select()
        .from(sessionCarts)
        .where(eq(sessionCarts.sessionId, guest.sessionId))
        .for("update");
      if (!cart) throw new BusinessError(ERROR_CODES.CART_EMPTY, "购物车是空的，请先选择菜品", 409);
      const cartRows = await tx
        .select()
        .from(sessionCartItems)
        .where(eq(sessionCartItems.sessionId, guest.sessionId))
        .orderBy(asc(sessionCartItems.createdAt), asc(sessionCartItems.id));
      if (cartRows.length === 0) {
        throw new BusinessError(ERROR_CODES.CART_EMPTY, "购物车是空的，请先选择菜品", 409);
      }

      // 顾客端菜单只展示启用分类下的菜品：分类被停用后，购物车残行既不能显示为可点，也不能通过直接提交绕过
      const disabledCategoryRow = await tx
        .select({ id: storeGoods.id })
        .from(storeGoods)
        .innerJoin(goods, eq(goods.id, storeGoods.goodsId))
        .innerJoin(categories, eq(categories.id, goods.categoryId))
        .where(
          and(
            eq(storeGoods.storeId, guest.storeId),
            inArray(storeGoods.id, [...new Set(cartRows.map((row) => row.storeGoodsId))]),
            ne(categories.status, "ACTIVE"),
          ),
        )
        .limit(1);
      if (disabledCategoryRow.length > 0) {
        throw new BusinessError(
          ERROR_CODES.CART_ITEM_UNAVAILABLE,
          "购物车中有商品已下架，请移除后重试",
          409,
        );
      }

      const items: CreateOrderItemInput[] = cartRows.map((row) => ({
        storeGoodsId: row.storeGoodsId,
        skuId: row.skuId ?? undefined,
        optionIds: normalizeOptionIds(row.optionIds),
        quantity: row.quantity,
        remark: row.remark ?? undefined,
      }));

      // 4) 复用订单核心落单（售罄/下架/选项变化由核心抛错，转成购物车不可用业务码）
      let created: Awaited<ReturnType<typeof createOrderInTx>>;
      try {
        created = await createOrderInTx(
          tx,
          {
            storeId: guest.storeId,
            items,
            dineType: "DINE_IN",
            tableSessionId: guest.sessionId,
            hold: input.hold,
            remark: input.remark?.trim() || undefined,
          },
          {
            // 代客单归到代客员工名下（操作人可追溯），顾客自助单没有 employeeId
            employeeId: guest.staff?.id ?? null,
            operatorName: guest.staff?.name ?? SELF_SERVICE_NAME,
            source: orderSource,
            guestId: guest.guestId,
            memberId: guest.memberId ?? null,
            clientPlatform: guest.memberId ? guest.channel : null,
            clientRequestId: input.opId,
            // 顾客端称重菜先下单，金额留给员工称重后录入（不可信前端金额）
            allowPendingWeight: true,
          },
        );
      } catch (err) {
        if (err instanceof BusinessError && err.bizCode === ERROR_CODES.VALIDATION_FAILED) {
          throw new BusinessError(ERROR_CODES.CART_ITEM_UNAVAILABLE, err.bizMessage, 409);
        }
        throw err;
      }

      // 5) 清空共享购物车并递增版本（同一事务：订单与购物车状态原子切换）
      await tx.delete(sessionCartItems).where(eq(sessionCartItems.sessionId, guest.sessionId));
      await tx
        .update(sessionCarts)
        .set({ version: cart.version + 1, updatedAt: new Date() })
        .where(eq(sessionCarts.sessionId, guest.sessionId));

      return {
        orderId: created.orderRow.id,
        kitchenTaskNo: created.kitchenTaskNo,
        alreadyExisted: false,
      };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const existing = await orderRepo.findByClientRequestId(guest.storeId, input.opId);
      if (existing && existing.tableSessionId === guest.sessionId) {
        return buildResultByOrderId(existing.id);
      }
    }
    throw err;
  }

  const result = await buildResultByOrderId(txResult.orderId);
  if (txResult.alreadyExisted) return result;

  // 事务已提交：打印下发 + 推送（Best-Effort，失败不影响已落单）
  if (txResult.kitchenTaskNo) await pushPendingToStore(guest.storeId);
  // 落单即出后厨单门店：顾客自己下单的未收款工单也要立刻上后厨大屏
  pushKdsEvent(
    {
      id: result.order.orderId,
      storeId: guest.storeId,
      status: result.order.status,
      orderNo: result.order.orderNo,
    },
    SOCKET_EVENTS.KDS_TICKET_NEW,
  );

  const tableInfo = await sessionRepo.findWithTable(guest.sessionId);
  const itemCount = result.order.items.reduce((sum, it) => sum + it.quantity, 0);
  try {
    emitToConsumerSession(guest.sessionId, SOCKET_EVENTS.CONSUMER_ORDER_UPDATED, {
      storeId: guest.storeId,
      sessionId: guest.sessionId,
      orderId: result.order.orderId,
      orderNo: result.order.orderNo,
      status: result.order.status,
      actorGuestId: guest.guestId,
    });
    emitToConsumerSession(guest.sessionId, SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, {
      storeId: guest.storeId,
      sessionId: guest.sessionId,
      status: "OPEN",
    });
    emitConsumerOrderCreatedToStaff(guest.storeId, {
      storeId: guest.storeId,
      sessionId: guest.sessionId,
      tableId: tableInfo?.session.tableId ?? null,
      tableName: tableInfo?.tableName ?? result.session.tableName,
      orderId: result.order.orderId,
      orderNo: result.order.orderNo,
      itemCount,
      totalAmount: result.order.totalAmount,
      source: orderSource,
    });
    // 清空后的购物车版本通知（前端据此清空本地购物车）
    const [cartRow] = await db
      .select({ version: sessionCarts.version })
      .from(sessionCarts)
      .where(eq(sessionCarts.sessionId, guest.sessionId))
      .limit(1);
    if (cartRow) {
      emitToConsumerSession(guest.sessionId, SOCKET_EVENTS.CONSUMER_CART_UPDATED, {
        storeId: guest.storeId,
        sessionId: guest.sessionId,
        version: cartRow.version,
        actorGuestId: guest.guestId,
        reason: "ORDER_SUBMITTED",
      });
    }
  } catch {
    // 实时推送 best-effort：落单/打印已成功，前端下次查询仍可见
  }
  return result;
}
