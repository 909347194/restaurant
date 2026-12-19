import type { CashShiftReport, ListCashShiftsQuery } from '@restaurant/shared'
import { http } from '@/api/http'

/**
 * 交班记录接口（店外管理端只读）：交班由门店收银台发起，管理端/财务只核对与追溯。
 * 渠道汇总与长短款均由服务端算，前端只展示。
 */
export const cashShiftApi = {
  list: (params: ListCashShiftsQuery) => http.get<CashShiftReport[]>('/cash-shifts', { params }),
  detail: (id: string) => http.get<CashShiftReport>(`/cash-shifts/${id}`),
}
