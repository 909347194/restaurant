import type { StoreTarget, TargetList, UpsertTargetInput } from '@restaurant/shared'
import { http } from '@/api/http'

/** 门店月度目标（营收 / 食材率 / 人工率 / 净利）：总部财务与超管设定，按门店 × 月份 upsert。 */
export const targetApi = {
  list: (month: string) => http.get<TargetList>('/targets', { params: { month } }),
  upsert: (body: UpsertTargetInput) => http.put<StoreTarget>('/targets', body),
  remove: (id: string) => http.delete<{ ok: boolean }>(`/targets/${id}`),
}
