import type {
  ListSettlementsQuery,
  Order,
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
  /** 补录渠道流水号（对账清单缺流水号订单）：仅已收款渠道单、受日结锁定约束，返回订单详情 */
  backfillChannelTxn: (orderId: string, channelTxnNo: string) =>
    http.patch<Order>(`/orders/${orderId}/channel-txn-no`, { channelTxnNo }),
  lock: (input: LockSettlementInput) => http.post<Settlement>('/settlements/lock', input),
  unlock: (id: string, input: UnlockSettlementInput) =>
    http.post<Settlement>(`/settlements/${id}/unlock`, input),
}
