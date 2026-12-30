import type {
  CostReport,
  CostReportQuery,
  FundsDailyDetailsQuery,
  FundsDailyDetailsReport,
  FundsDailyQuery,
  FundsDailyReport,
  HqRiskSummary,
  HqRiskSummaryQuery,
  OverviewDailyTrend,
  OverviewDailyTrendQuery,
  OverviewQuery,
  OverviewReport,
  SalesByHourQuery,
  SalesByHourReport,
  SalesReport,
  SalesReportQuery,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 经营报表：财务/超管跨店，门店管理层本店；数据来自订单与售后调整记录。 */
export const reportApi = {
  sales: (query: SalesReportQuery) => http.get<SalesReport>('/reports/sales', { params: query }),
  /** 销售报表·时段分布：同区间/同门店，按北京时间下单小时聚合 + 午市/晚市/其他三段占比 */
  salesByHour: (query: SalesByHourQuery) =>
    http.get<SalesByHourReport>('/reports/sales/by-hour', { params: query }),
  fundsDaily: (query: FundsDailyQuery) =>
    http.get<FundsDailyReport>('/reports/funds-daily', { params: query }),
  fundsDailyDetails: (query: FundsDailyDetailsQuery) =>
    http.get<FundsDailyDetailsReport>('/reports/funds-daily/details', { params: query }),
  /** 成本分析：店外管理端只读，食材成本由 API 内库存业务事件事实聚合，前端不自行拼成本 */
  cost: (query: CostReportQuery) => http.get<CostReport>('/reports/cost', { params: query }),
  /** 经营总览：按自然月「门店 × 指标」一表看全 + 目标达成 + 异常提示 */
  overview: (query: OverviewQuery) => http.get<OverviewReport>('/reports/overview', { params: query }),
  /** 经营总览·门店日趋势：近 7/14/30 天各店每日营业额与订单数（只读） */
  overviewDailyTrend: (query: OverviewDailyTrendQuery) =>
    http.get<OverviewDailyTrend>('/reports/overview/daily-trend', { params: query }),
  /** 总部待办·近 N 日风控提醒（反结次数 + 退菜/售后金额） */
  hqRiskSummary: (query: HqRiskSummaryQuery) =>
    http.get<HqRiskSummary>('/reports/hq-risk-summary', { params: query }),
}
