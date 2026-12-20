import type {
  CreateOrderAdjustmentInput,
  DailyAdjustmentSummary,
  OrderAdjustment,
} from "@restaurant/shared";
import { http } from "@/api/http";

/**
 * 售后退款/退菜/折扣（已收款订单）：
 * 收银线（店长/经理，pos:cashier:write）可在收银台现场登记，数据范围限本店；
 * 后端按行快照算退菜金额并回补库存、出退款单，列表页仍在管理后台（财务/超管）。
 */
export const orderAdjustmentApi = {
  create: (input: CreateOrderAdjustmentInput) => http.post<OrderAdjustment>("/order-adjustments", input),
  /** 当班资金预警：本店当日（北京自然日）退款/折扣/免单累计 */
  dailySummary: (storeId: string) =>
    http.get<DailyAdjustmentSummary>("/order-adjustments/daily-summary", { params: { storeId } }),
};
