/**
 * 日结单接口（店长工作台）：
 * - 列表 / 详情：读门槛 settlement:read；
 * - 锁定 / 反结：写门槛 settlement:lock 或 pos:daily:write（后端两码任一即放行）；
 * - 反结原因必填（1..200 字），写审计链；锁定 body 以 shared schema 为准（storeId + bizDate + 可选 note）。
 *
 * 工厂化：默认用收银台主会话 client；店长工作台独立窗口注入 auth:bootstrap 设备凭证 client。
 */
import type {
  ListSettlementsQuery,
  LockSettlementInput,
  PageData,
  Settlement,
  TodaySettlementLock,
  UnlockSettlementInput,
} from "@restaurant/shared";
import { http, type HttpClient } from "@/api/http";

export function createSettlementApi(client: HttpClient = http) {
  return {
    todayLock: (storeId: string) =>
      client.get<TodaySettlementLock>("/settlements/today-lock", { params: { storeId } }),
    list: (query: Partial<ListSettlementsQuery>) =>
      client.get<PageData<Settlement>>("/settlements", { params: query }),
    detail: (id: string) => client.get<Settlement>(`/settlements/${id}`),
    lock: (input: LockSettlementInput) =>
      client.post<Settlement>("/settlements/lock", input),
    unlock: (id: string, input: UnlockSettlementInput) =>
      client.post<Settlement>(`/settlements/${id}/unlock`, input),
  };
}

export const settlementApi = createSettlementApi();
