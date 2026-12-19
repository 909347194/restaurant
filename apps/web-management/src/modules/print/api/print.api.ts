import type {
  CreatePrinterInput,
  PageData,
  PrintPrinter,
  PrintTask,
  ReprintTaskInput,
  ResolveTaskInput,
  UpdatePrinterInput,
  ListPrintTasksQuery,
  ListPrintersQuery,
} from '@restaurant/shared'
import { http } from '@/api/http'

/**
 * 打印管理接口（店外管理端）：设备配置 + 任务查询/异常确认/补打。
 * 管理端不直连门店硬件，所有指令经此 API 落库后由云端 Socket.IO 下发。
 */
export const printApi = {
  // 设备配置
  printers: (params: Partial<ListPrintersQuery>) =>
    http.get<PageData<PrintPrinter>>('/print/printers', { params }),
  createPrinter: (input: CreatePrinterInput) =>
    http.post<PrintPrinter>('/print/printers', input),
  updatePrinter: (id: string, input: UpdatePrinterInput) =>
    http.patch<PrintPrinter>(`/print/printers/${id}`, input),

  // 任务管理
  tasks: (params: Partial<ListPrintTasksQuery>) =>
    http.get<PageData<PrintTask>>('/print/tasks', { params }),
  task: (id: string) => http.get<PrintTask>(`/print/tasks/${id}`),
  resolve: (id: string, input: ResolveTaskInput) =>
    http.post<PrintTask>(`/print/tasks/${id}/resolve`, input),
  reprint: (id: string, input: ReprintTaskInput = {}) =>
    http.post<PrintTask>(`/print/tasks/${id}/reprint`, input),
}
