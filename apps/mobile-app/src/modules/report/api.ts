import type { SalesReport, SalesReportQuery } from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 经营数据接口（App 只读）：
 * - sales：GET /reports/sales，服务端按权限 + 数据范围（组织子树）过滤；
 *   缺省区间由后端给近 30 天，端上只在用户选了区间时显式传，避免两端默认值各写一份。
 *
 * 注意 storeId 只在跨店角色（总部/财务）下才有意义，普通店长传不传都是本店 ——
 * 越权指定他店由后端 assertStoreInScope 拦 403，端上不做也不该做范围判断。
 */
export const reportApi = {
  sales: (query: SalesReportQuery = {}) =>
    http.get<SalesReport>("/reports/sales", { params: { ...query } }),
};

export const reportKeys = {
  all: ["report"] as const,
  /**
   * 区间 + 门店 + 粒度都进 key：切换任意一项都是另一份数据，不能互相串味。
   * storeId 必须进 key —— 总部「全部 / 按门店 / 单店」是同一区间下的三份不同结果，
   * 漏了它就会出现"点进 A 店却看到上次全量缓存"的脏数据。
   */
  sales: (params: {
    startDate: string;
    endDate: string;
    granularity?: string;
    storeId?: string | null;
  }) =>
    [
      ...reportKeys.all,
      "sales",
      params.storeId ?? "ALL",
      params.startDate,
      params.endDate,
      params.granularity ?? "AUTO",
    ] as const,
};
