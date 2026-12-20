/**
 * 店内退菜操作的共享逻辑（点单页 + 收款页共用，前端口径与后端一致）：
 * - 未收款（CREATED）订单：行级「划菜」→ POST /orders/:id/items/:itemId/void，减应收、不改快照；
 * - 已收款（PAID/PREPARING/COMPLETED）订单：行级「售后退菜」→ POST /order-adjustments RETURN_ITEM，
 *   按行快照比例退款、回补库存、出退款单；收银线（店长/经理）现场可办，不再只能账外退现金。
 * 可退数量 = 原数量 - 已划数量 - 已售后退数量。
 */
import { ref, type Ref } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { orderNetAmount, type CreateOrderAdjustmentInput, type Order, type OrderItem } from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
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

export function useOrderItemOps(sessionId: Ref<string>) {
  const queryClient = useQueryClient();
  const opOpen = ref(false);
  const opMode = ref<ItemOpMode>("void");
  const opOrder = ref<Order | null>(null);
  const opItem = ref<OrderItem | null>(null);
  const opReturnable = ref(1);
  const opSubmitting = ref(false);
  // 整单退款（已收款订单 REFUND）：默认带出当前剩余可退净额，店长/经理可改小金额（部分退款）
  const refundOpen = ref(false);
  const refundTarget = ref<Order | null>(null);
  const refundAmount = ref(0);
  const refundReason = ref("");
  const refundSubmitting = ref(false);
  // 资金复核：退款与免单必填，复核人工号 + 本人 4-6 位 PIN（与登录密码隔离）
  const reviewerEmployeeNo = ref("");
  const reviewPin = ref("");
  const reviewBusy = ref(false);
  /** 退款弹窗模式：refund=整单退款，comp=免单（全额折扣）；切换确认动作与文案 */
  const compMode = ref(false);

  async function refreshSession(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
      queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
    ]);
  }

  function askVoid(order: Order, item: OrderItem): void {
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

  async function confirmOp(payload: { quantity: number; reason: string }): Promise<void> {
    const order = opOrder.value;
    const item = opItem.value;
    if (!order || !item || opSubmitting.value) return;
    opSubmitting.value = true;
    try {
      if (opMode.value === "void") {
        const updated = await orderApi.voidItem(order.id, item.id, {
          quantity: payload.quantity,
          reason: payload.reason,
        });
        if (updated.status === "CANCELLED") {
          toast.success(`「${item.goodsName}」已全部退菜，订单 ${order.orderNo} 已自动取消`);
        } else {
          toast.success(`已退「${item.goodsName}」×${payload.quantity}，本单应收 ${formatMoney(updated.totalAmount)}`);
        }
      } else {
        const adj = await orderAdjustmentApi.create({
          orderId: order.id,
          type: "RETURN_ITEM",
          items: [{ orderItemId: item.id, quantity: payload.quantity }],
          reason: payload.reason,
        });
        toast.success(`已退「${item.goodsName}」×${payload.quantity}，退款 ${formatMoney(adj.amount)}`);
      }
      opOpen.value = false;
      await refreshSession();
    } catch {
      // 请求层已按后端 message 提示（如可退数量不足/已收款不可划菜）
    } finally {
      opSubmitting.value = false;
    }
  }

  function openFundDialog(order: Order, comp: boolean): void {
    const remaining = orderNetAmount(order);
    if (remaining <= 0) {
      toast.info("该订单已无可退金额");
      return;
    }
    refundTarget.value = order;
    refundAmount.value = remaining;
    refundReason.value = comp ? "经理确认免单" : "";
    reviewerEmployeeNo.value = "";
    reviewPin.value = "";
    compMode.value = comp;
    refundOpen.value = true;
  }

  function askRefund(order: Order): void {
    openFundDialog(order, false);
  }

  function askComp(order: Order): void {
    openFundDialog(order, true);
  }

  /** 从复核表单取 approver；格式/双人/资格由后端校验，这里只做前端必填提示 */
  function readApprover(): CreateOrderAdjustmentInput["approver"] | null {
    const employeeNo = reviewerEmployeeNo.value.trim();
    const pin = reviewPin.value.trim();
    if (!/^\d{11}$/.test(employeeNo)) {
      toast.warning("请输入复核人 11 位工号");
      return null;
    }
    if (!/^\d{4,6}$/.test(pin)) {
      toast.warning("请输入复核人 4-6 位资金 PIN");
      return null;
    }
    return { employeeNo, pin };
  }

  async function confirmRefund(): Promise<void> {
    const order = refundTarget.value;
    if (!order || refundSubmitting.value) return;
    const amount = Math.round(Number(refundAmount.value) * 100) / 100;
    const remaining = orderNetAmount(order);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.warning("请输入大于 0 的退款金额");
      return;
    }
    if (amount > remaining) {
      toast.warning(`该单当前最多可退 ${formatMoney(remaining)}`);
      return;
    }
    const reason = refundReason.value.trim();
    if (reason.length < 2) {
      toast.warning("请填写退款原因（至少 2 个字）");
      return;
    }
    const approver = readApprover();
    if (!approver) return;
    refundSubmitting.value = true;
    try {
      await orderAdjustmentApi.create({ orderId: order.id, type: "REFUND", amount, reason, approver });
      toast.success(`已登记退款 ${formatMoney(amount)}（复核人已留痕），请现场退还给顾客并留存凭证`);
      refundOpen.value = false;
      await refreshSession();
    } catch {
      // 请求层已提示
    } finally {
      refundSubmitting.value = false;
    }
  }

  /** 免单 = 按剩余净额登记全额折扣，同样需经理 PIN 复核（操作日志记录为「免单」双人） */
  async function confirmComp(): Promise<void> {
    const order = refundTarget.value;
    if (!order || reviewBusy.value) return;
    const amount = orderNetAmount(order);
    if (amount <= 0) {
      toast.info("该订单已无可免金额");
      return;
    }
    const approver = readApprover();
    if (!approver) return;
    const reason = refundReason.value.trim() || "经理确认免单";
    reviewBusy.value = true;
    try {
      await orderAdjustmentApi.create({ orderId: order.id, type: "DISCOUNT", amount, reason, approver });
      toast.success(`已免单 ${formatMoney(amount)}（复核人已留痕）`);
      refundOpen.value = false;
      await refreshSession();
    } catch {
      // 请求层已提示
    } finally {
      reviewBusy.value = false;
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
    refundAmount,
    refundReason,
    refundSubmitting,
    askRefund,
    confirmRefund,
    confirmComp,
    askComp,
    compMode,
    reviewerEmployeeNo,
    reviewPin,
    reviewBusy,
    refreshSession,
  };
}