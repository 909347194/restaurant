import type { ListPrintJobsQuery, PageData, PrintJob } from "@restaurant/shared";
import { http } from "@/api/http";

/** 打印历史/补打（门店管理层，§4）：人工补打挂原单留痕 */
export const printApi = {
  jobs: (params: Partial<ListPrintJobsQuery>) =>
    http.get<PageData<PrintJob>>("/print/jobs", { params }),
  reprint: (jobId: string) => http.post<PrintJob>(`/print/jobs/${jobId}/reprint`),
};
