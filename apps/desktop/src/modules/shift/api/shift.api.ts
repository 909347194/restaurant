import type { CashShiftReport, CreateCashShiftInput, ListCashShiftsQuery } from "@restaurant/shared";
import { http } from "@/api/http";

/** 交班接口（D7）：渠道汇总与长短款服务端算 */
export const shiftApi = {
  create: (input: CreateCashShiftInput) => http.post<CashShiftReport>("/cash-shifts", input),
  list: (query: ListCashShiftsQuery) => http.get<CashShiftReport[]>("/cash-shifts", { params: query }),
};
