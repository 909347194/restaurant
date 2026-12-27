import type {
  CreatePayablePaymentInput,
  CreateSupplierInput,
  ListPayablesQuery,
  ListSuppliersQuery,
  Payable,
  PayableList,
  PayableSummary,
  Supplier,
  SupplierList,
  UpdateSupplierInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 供应商主数据（总部维护，门店只读）。 */
export const supplierApi = {
  list: (query: ListSuppliersQuery) => http.get<SupplierList>('/suppliers', { params: query }),
  create: (body: CreateSupplierInput) => http.post<Supplier>('/suppliers', body),
  update: (id: string, body: UpdateSupplierInput) => http.patch<Supplier>(`/suppliers/${id}`, body),
}

/** 应付账款（采购审核入库自动生成，总部登记付款）。 */
export const payableApi = {
  list: (query: ListPayablesQuery) => http.get<PayableList>('/payables', { params: query }),
  summary: (query: ListPayablesQuery) => http.get<PayableSummary>('/payables/summary', { params: query }),
  detail: (id: string) => http.get<Payable>(`/payables/${id}`),
  pay: (id: string, body: CreatePayablePaymentInput) => http.post<Payable>(`/payables/${id}/payments`, body),
}
