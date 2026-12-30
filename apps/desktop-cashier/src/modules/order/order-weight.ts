/**
 * 称重菜待录入金额判断与收银台录入流程（点单页 / 收款页共用）。
 * 口径与后端一致：WEIGHTED 行 weight 为空或有效金额（lineAmount - voidedAmount）<= 0 视为待称重。
 */
import { ref, type Ref } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import type { Order, OrderItem } from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { orderApi } from "./api/order.api";

export function isPendingWeightItem(item: OrderItem): boolean {
  if (item.pricingType !== "WEIGHTED") return false;
  const effectiveAmount = Math.max(0, Number(item.lineAmount ?? 0) - Number(item.voidedAmount ?? 0));
  const hasWeight = item.weight !== null && item.weight !== undefined && Number(item.weight) > 0;
  return !hasWeight || effectiveAmount <= 0;
}

export function orderHasPendingWeight(order: Order): boolean {
  return (order.items ?? []).some(
    (item) => isPendingWeightItem(item) && item.quantity - (item.voidedQuantity ?? 0) > 0,
  );
}

export function useOrderWeightEntry(sessionId: Ref<string>) {
  const queryClient = useQueryClient();
  const weightOpen = ref(false);
  const weightOrder = ref<Order | null>(null);
  const weightItem = ref<OrderItem | null>(null);
  const weightSubmitting = ref(false);

  function askWeight(order: Order, item: OrderItem): void {
    if (order.status !== "CREATED") {
      toast.warning("仅待收款订单可录入称重金额");
      return;
    }
    if (item.servedAt) {
      toast.warning(`「${item.goodsName}」已上菜，不可再修改称重金额`);
      return;
    }
    if (!isPendingWeightItem(item)) {
      toast.info(`「${item.goodsName}」已录入称重金额`);
      return;
    }
    weightOrder.value = order;
    weightItem.value = item;
    weightOpen.value = true;
  }

  async function confirmWeight(payload: { amount: number; weight?: number }): Promise<void> {
    const order = weightOrder.value;
    const item = weightItem.value;
    if (!order || !item || weightSubmitting.value) return;
    if (!Number.isFinite(payload.amount) || payload.amount <= 0) {
      toast.warning("请输入大于 0 的称重金额");
      return;
    }
    weightSubmitting.value = true;
    try {
      const updated = await orderApi.updateItemWeight(order.id, item.id, {
        amount: payload.amount,
        ...(payload.weight !== undefined ? { weight: payload.weight } : {}),
      });
      toast.success(
        `已录入「${item.goodsName}」称重金额 ${formatMoney(payload.amount)}，订单应收 ${formatMoney(updated.totalAmount)}`,
      );
      weightOpen.value = false;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["table-session", sessionId.value] }),
        queryClient.invalidateQueries({ queryKey: ["table-sessions"] }),
      ]);
    } catch {
      // 请求层已统一提示（如已上菜/非称重菜/已收款）
    } finally {
      weightSubmitting.value = false;
    }
  }

  return {
    weightOpen,
    weightOrder,
    weightItem,
    weightSubmitting,
    askWeight,
    confirmWeight,
  };
}
