/**
 * 门店打印任务接口（店长工作台）：
 * - 任务列表 / 详情：按本店范围查询（storeId 由调用方锁死为设备门店）；
 * - 异常确认（resolve）/ 补打（reprint）：结果未知或失败任务才可出现按钮，状态由后端再校验。
 *
 * 打印设备配置（云端设备建档）留 web「打印设备」页，本模块不提供 createPrinter/updatePrinter。
 * 工厂化：默认用收银台主会话 client；店长工作台独立窗口注入 auth:bootstrap 设备凭证 client。
 */
import type {
  ListPrintTasksQuery,
  PageData,
  PrintPrinter,
  PrintTask,
  ReprintTaskInput,
  ResolveTaskInput,
} from "@restaurant/shared";
import { http, type HttpClient } from "@/api/http";

export function createPrintApi(client: HttpClient = http) {
  return {
    /** 本店云端打印设备（只读参考：设置页绑定编码必须与这里一致才能路由任务） */
    printers: (params: { storeId?: string; kind?: string; pageSize?: number } = {}) =>
      client.get<PageData<PrintPrinter>>("/print/printers", { params }),
    tasks: (params: Partial<ListPrintTasksQuery>) =>
      client.get<PageData<PrintTask>>("/print/tasks", { params }),
    task: (id: string) => client.get<PrintTask>(`/print/tasks/${id}`),
    resolve: (id: string, input: ResolveTaskInput) =>
      client.post<PrintTask>(`/print/tasks/${id}/resolve`, input),
    reprint: (id: string, input: ReprintTaskInput = {}) =>
      client.post<PrintTask>(`/print/tasks/${id}/reprint`, input),
    /** 超时扫描（SENT 无回执 → UNKNOWN）：可随页面刷新顺带触发，后台仍有定时任务兜底 */
    scanTimeout: () =>
      client.post<{ changedCount: number; taskNos: string[] }>("/print/tasks/scan-timeout"),
  };
}

export const printApi = createPrintApi();
