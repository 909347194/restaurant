import type {
  ListSettlementsQuery,
  LockSettlementInput,
  PageData,
  Settlement,
  UnlockSettlementInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 日结锁定（店外管理端）：列表/详情只读，锁定与反结为资金写入口。 */
export const settlementApi = {
  list: (query: Partial<ListSettlementsQuery>) =>
    http.get<PageData<Settlement>>('/settlements', { params: query }),
  detail: (id: string) => http.get<Settlement>(`/settlements/${id}`),
  lock: (input: LockSettlementInput) => http.post<Settlement>('/settlements/lock', input),
  unlock: (id: string, input: UnlockSettlementInput) =>
    http.post<Settlement>(`/settlements/${id}/unlock`, input),
}
