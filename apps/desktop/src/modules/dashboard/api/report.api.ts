import type { SalesReport, SalesReportQuery } from "@restaurant/shared";
import { http } from "@/api/http";

/** 经营报表：收银台经营概况复用同一接口与口径（D10，不造第二套口径） */
export const reportApi = {
  sales: (query: SalesReportQuery) => http.get<SalesReport>("/reports/sales", { params: query }),
};
