import type {
  FundsDailyDetailsQuery,
  FundsDailyDetailsReport,
  FundsDailyQuery,
  FundsDailyReport,
  SalesReport,
  SalesReportQuery,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 经营报表：财务/超管跨店，门店管理层本店；数据来自订单与售后调整记录。 */
export const reportApi = {
  sales: (query: SalesReportQuery) => http.get<SalesReport>('/reports/sales', { params: query }),
  fundsDaily: (query: FundsDailyQuery) =>
    http.get<FundsDailyReport>('/reports/funds-daily', { params: query }),
  fundsDailyDetails: (query: FundsDailyDetailsQuery) =>
    http.get<FundsDailyDetailsReport>('/reports/funds-daily/details', { params: query }),
}
