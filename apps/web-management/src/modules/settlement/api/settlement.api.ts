import type {
  ListSettlementsQuery,
  LockSettlementInput,
  PageData,
  ReconciliationQuery,
  ReconciliationReport,
  Settlement,
  UnlockSettlementInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 日结锁定（店外管理端）：列表/详情只读，锁定与反结为资金写入口。 */
export const settlementApi = {
  list: (query: Partial<ListSettlementsQuery>) =>
    http.get<PageData<Settlement>>('/settlements', { params: query }),
  detail: (id: string) => http.get<Settlement>(`/settlements/${id}`),
  /** 日结对账清单：某店某营业日的收款明细 + 按支付方式小计 + 缺流水号统计 */
  reconciliation: (query: ReconciliationQuery) =>
    http.get<ReconciliationReport>('/settlements/reconciliation', { params: query }),
  lock: (input: LockSettlementInput) => http.post<Settlement>('/settlements/lock', input),
  unlock: (id: string, input: UnlockSettlementInput) =>
    http.post<Settlement>(`/settlements/${id}/unlock`, input),
}
