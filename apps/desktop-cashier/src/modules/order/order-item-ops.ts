/**
 * 店内退菜与资金调整的共享逻辑（点单页 + 收款页共用，前端口径与后端一致）：
 * - 未收款（CREATED）订单：行级「划菜」→ POST /orders/:id/items/:itemId/void，减应收、不改快照；
 *   已上菜行禁止未收款退菜；门店角色退菜须复核经理 11 位工号 + 资金 PIN 双人复核；
 * - 已收款（PAID/PREPARING/COMPLETED）订单：行级「售后退菜」→ POST /order-adjustments RETURN_ITEM，
 *   按行快照比例退款、回补库存、出退款单；同样须复核经理工号 + 资金 PIN 双人复核；
 * - 整单退款（REFUND）/ 经理免单（DISCOUNT 覆盖剩余净额）：资金操作，必填复核人工号 + 资金 PIN 双人复核。
 * 可退数量 = 原数量 - 已划数量 - 已售后退数量。
 */
import { ref, type Ref } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { orderNetAmount, type Order, type OrderItem } from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { useSettlementLockStore } from "@/stores/settlement-lock.store";
import { orderApi } from "./api/order.api";
import { orderAdjustmentApi } from "./api/adjustment.api";
import { returnableQuantity, voidableQuantity } from "./order-ops";

export {
  returnedAmountByItem,
  returnedQuantityByItem,
  returnableQuantity,
  voidableQuantity,
} from "./order-ops";
export type ItemOpMode = "void" | "return";

/** 资金调整弹窗回传的复核表单（校验与提交在 confirmFund 统一处理） */
export interface FundAdjustPayload {
  amount: number;
  reason: string;
  employeeNo: string;
  pin: string;
}

export function useOrderItemOps(sessionId: Ref<string>) {
  const queryClient = useQueryClient();
  const settlementLock = useSettlementLockStore();

  /** 日结锁定后禁止划菜/售后调整；后端 settlement.guard 仍兜底跨日单 */
  function guardDayLocked(): boolean {
    if (!settlementLock.isLocked) return false;
    toast.error(settlementLock.lockedHint || "今日已日结锁定，不可调整订单");
    return true;
  }
  const opOpen = ref(false);
  const opMode = ref<ItemOpMode>("void");
  const opOrder = ref<Order | null>(null);
  const opItem = ref<OrderItem | null>(null);
  const opReturnable = ref(1);
  const opSubmitting = ref(false);
  // 整单退款 / 免单共用同一个弹窗与提交锁：退款式可改小金额（部分退款），免单锁死为剩余净额
  const refundOpen = ref(false);
  const refundTarget = ref<Order | null>(null);
  const refundSubmitting = ref(false);
  /** 退款弹窗模式：refund=整单退款，comp=免单（全额折扣）；决定提交类型、文案与金额口径 */
  const compMode = ref(false);

  async function refreshSession(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
      queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    ]);
  }

  function askVoid(order: Order, item: OrderItem): void {
    if (guardDayLocked()) return;
    if (item.servedAt) {
      toast.warning(`「${item.goodsName}」已上菜，未收款阶段不可退菜；请先收款，再走售后退菜/退款`);
      return;
    }
    const qty = voidableQuantity(item);
    if (qty <= 0) {
      toast.info(`「${item.goodsName}」已全部退菜`);
      return;
    }
    opMode.value = "void";
    opOrder.value = order;
    opItem.value = item;
    opReturnable.value = qty;
    opOpen.value = true;
  }

  function askReturn(order: Order, item: OrderItem): void {
    if (guardDayLocked()) return;
    const qty = returnableQuantity(order, item);
    if (qty <= 0) {
      toast.info(`「${item.goodsName}」暂无可退数量`);
      return;
    }
    opMode.value = "return";
    opOrder.value = order;
    opItem.value = item;
    opReturnable.value = qty;
    opOpen.value = true;
  }

  async function confirmOp(payload: {
    quantity: number;
    reason: string;
    employeeNo: string;
    pin: string;
  }): Promise<void> {
    if (guardDayLocked()) return;
    const order = opOrder.value;
    const item = opItem.value;
    if (!order || !item || opSubmitting.value) return;
    const reason = payload.reason.trim();
    if (reason.length < 2) {
      toast.warning("请填写退菜原因（至少 2 个字）");
      return;
    }
    const employeeNo = payload.employeeNo.trim();
    const pin = payload.pin.trim();
    if (!/^\d{11}$/.test(employeeNo)) {
      toast.warning("请输入复核人 11 位工号");
      return;
    }
    if (!/^\d{4,6}$/.test(pin)) {
      toast.warning("请输入复核人 4-6 位资金 PIN");
      return;
    }
    opSubmitting.value = true;
    try {
      if (opMode.value === "void") {
        const updated = await orderApi.voidItem(order.id, item.id, {
          quantity: payload.quantity,
          reason,
          approver: { employeeNo, pin },
        });
        if (updated.status === "CANCELLED") {
          toast.success(`「${item.goodsName}」已全部退菜，订单 ${order.orderNo} 已自动取消（复核人已留痕）`);
        } else {
          toast.success(
            `已退「${item.goodsName}」×${payload.quantity}，本单应收 ${formatMoney(updated.totalAmount)}（复核人已留痕）`,
          );
        }
      } else {
        const adj = await orderAdjustmentApi.create({
          orderId: order.id,
          type: "RETURN_ITEM",
          items: [{ orderItemId: item.id, quantity: payload.quantity }],
          reason,
          approver: { employeeNo, pin },
        });
        toast.success(
          `已退「${item.goodsName}」×${payload.quantity}，退款 ${formatMoney(adj.amount)}（复核人已留痕）`,
        );
      }
      opOpen.value = false;
      await refreshSession();
    } catch {
      // 请求层已按后端 message 提示（如复核未通过/可退数量不足/已上菜不可退）
    } finally {
      opSubmitting.value = false;
    }
  }

  function openFundDialog(order: Order, comp: boolean): void {
    if (guardDayLocked()) return;
    const remaining = orderNetAmount(order);
    if (remaining <= 0) {
      toast.info(comp ? "该订单已无可免金额" : "该订单已无可退金额");
      return;
    }
    refundTarget.value = order;
    compMode.value = comp;
    refundOpen.value = true;
  }

  function askRefund(order: Order): void {
    openFundDialog(order, false);
  }

  function askComp(order: Order): void {
    openFundDialog(order, true);
  }

  /**
   * 整单退款 / 经理免单的统一提交入口（两个入口只有类型与金额口径不同）：
   * - 免单：type=DISCOUNT，金额恒为当前剩余净额（后端据此识别「免单」进入双人复核与 COMP 操作日志）；
   * - 退款：type=REFUND，金额取弹窗输入，可部分退，不得超过剩余净额；
   * - 两者都必须带复核经理 11 位工号 + 4-6 位资金 PIN，由后端校验资格与「非本人」原则。
   */
  async function confirmFund(payload: FundAdjustPayload): Promise<void> {
    if (guardDayLocked()) return;
    const order = refundTarget.value;
    if (!order || refundSubmitting.value) return;
    const comp = compMode.value;
    const remaining = orderNetAmount(order);
    const rawAmount = comp ? remaining : Math.round(Number(payload.amount) * 100) / 100;
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      toast.warning(comp ? "该订单已无可免金额" : "请输入大于 0 的退款金额");
      return;
    }
    if (rawAmount > remaining) {
      toast.warning(`该单当前最多可退 ${formatMoney(remaining)}`);
      return;
    }
    const reason = payload.reason.trim() || (comp ? "经理确认免单" : "");
    if (reason.length < 2) {
      toast.warning(`请填写${comp ? "免单" : "退款"}原因（至少 2 个字）`);
      return;
    }
    if (!/^\d{11}$/.test(payload.employeeNo)) {
      toast.warning("请输入复核人 11 位工号");
      return;
    }
    if (!/^\d{4,6}$/.test(payload.pin)) {
      toast.warning("请输入复核人 4-6 位资金 PIN");
      return;
    }
    refundSubmitting.value = true;
    try {
      await orderAdjustmentApi.create({
        orderId: order.id,
        type: comp ? "DISCOUNT" : "REFUND",
        amount: rawAmount,
        reason,
        approver: { employeeNo: payload.employeeNo, pin: payload.pin },
      });
      toast.success(
        comp
          ? `已免单 ${formatMoney(rawAmount)}（复核人已留痕）`
          : `已登记退款 ${formatMoney(rawAmount)}（复核人已留痕），请现场退还给顾客并留存凭证`,
      );
      refundOpen.value = false;
      await refreshSession();
    } catch {
      // 请求层已提示
    } finally {
      refundSubmitting.value = false;
    }
  }

  return {
    opOpen,
    opMode,
    opOrder,
    opItem,
    opReturnable,
    opSubmitting,
    askVoid,
    askReturn,
    confirmOp,
    refundOpen,
    refundTarget,
    refundSubmitting,
    askRefund,
    askComp,
    compMode,
    confirmFund,
    refreshSession,
  };
}
