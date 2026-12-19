import type { ListOperationLogsQuery, OperationLog, PageData } from '@restaurant/shared'
import { http } from '@/api/http'

/** 操作日志查询（店外管理端，只读；日志只由业务写入点在服务端事务内产生，无写接口）。 */
export const operationLogApi = {
  list: (params: Partial<ListOperationLogsQuery>) =>
    http.get<PageData<OperationLog>>('/operation-logs', { params }),
}
