import type { SalesReport, SalesReportQuery } from '@restaurant/shared'
import { http } from '@/api/http'

/** 销售报表：财务/超管只读，跨店汇总；数据来自订单快照。 */
export const reportApi = {
  sales: (query: SalesReportQuery) => http.get<SalesReport>('/reports/sales', { params: query }),
}
