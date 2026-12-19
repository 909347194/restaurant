import type { PayrollQuery, PayrollReport } from '@restaurant/shared'
import { http } from '@/api/http'

/** 薪资核算：财务/超管只读，按门店汇总在职月薪。 */
export const financeApi = {
  payroll: (query: PayrollQuery = {}) => http.get<PayrollReport>('/finance/payroll', { params: query }),
}
