import type {
  CreateTableSessionInput,
  ListTableSessionsQuery,
  MergeTableSessionInput,
  QrOpenTableSessionInput,
  QrOpenTableSessionResult,
  TableSession,
  UpdateTableSessionInput,
} from "@restaurant/shared";
import { http } from "@/api/http";

/** 桌台会话接口（《收银端 desktop 设计》§4） */
export const tableSessionApi = {
  list: (query: ListTableSessionsQuery) =>
    http.get<TableSession[]>("/table-sessions", { params: query }),
  /** 会话详情（点单/收款页用，带 orders 含行快照） */
  detail: (id: string) => http.get<TableSession>(`/table-sessions/${id}`),
  create: (input: CreateTableSessionInput) => http.post<TableSession>("/table-sessions", input),
  update: (id: string, input: UpdateTableSessionInput) =>
    http.patch<TableSession>(`/table-sessions/${id}`, input),
  merge: (id: string, input: MergeTableSessionInput) =>
    http.post<TableSession>(`/table-sessions/${id}/merge`, input),
  /** 结账：存在未收款订单时后端返回 400 */
  settle: (id: string) => http.post<TableSession>(`/table-sessions/${id}/settle`),
  /** 清台：SETTLED → CLOSED，重复清台幂等 */
  close: (id: string) => http.post<TableSession>(`/table-sessions/${id}/close`),
  /** 结账后加菜：SETTLED（待清台）→ OPEN（用餐中），重新允许挂单加菜，加完需再次收款结账 */
  reopen: (id: string) => http.post<TableSession>(`/table-sessions/${id}/reopen`),
  /** 扫码开台（D11 P3）：created=false 表示同桌已有会话，直接进入 */
  openByQr: (input: QrOpenTableSessionInput) =>
    http.post<QrOpenTableSessionResult>("/table-sessions/qr", input),
};
