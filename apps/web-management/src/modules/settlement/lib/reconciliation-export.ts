/**
 * 日结对账清单导出（纯函数，便于单测）：把后端对账清单转成两张 Excel 表。
 * - 表 1「按支付方式汇总」：按收款方式的小计，对账时先看各渠道合计是否与渠道账单总额一致；
 * - 表 2「收款明细」：一笔已收款订单一行，列出渠道流水号与「缺流水号」标记，供逐笔勾对。
 * 金额保持数值类型（便于财务二次求和）；时间为北京时间（与日结/资金日报同一时区口径）。
 */
import {
  ORDER_DINE_TYPE_LABELS,
  ORDER_SOURCE_LABELS,
  PAYMENT_METHOD_LABELS,
  beijingDateTime,
  type ReconciliationReport,
  type ReconciliationRow,
} from '@restaurant/shared'
import type { ExcelSheet } from '@/shared/utils/export-excel'

export const RECONCILIATION_SUMMARY_SHEET = '按支付方式汇总'
export const RECONCILIATION_DETAIL_SHEET = '收款明细'

export const RECONCILIATION_SUMMARY_HEADERS = ['支付方式', '订单数', '应收合计', '实收合计', '缺流水号笔数']

export const RECONCILIATION_DETAIL_HEADERS = [
  '订单号',
  '收款时间',
  '支付方式',
  '用餐方式',
  '桌号',
  '应收金额',
  '实收金额',
  '找零',
  '渠道流水号',
  '流水号状态',
  '收款人',
  '订单来源',
]

/** 流水号状态：缺流水号 / 已登记 / —（现金等无需渠道流水号的方式） */
function txnState(row: ReconciliationRow): string {
  if (row.missingChannelTxn) return '缺流水号'
  if (row.channelTxnNo) return '已登记'
  return '—'
}

/** 文件名去掉 Windows/Excel 不允许的字符，避免导出后无法保存 */
export function reconciliationFileName(
  report: Pick<ReconciliationReport, 'storeName' | 'bizDate'>,
): string {
  const safeStore = report.storeName.replace(/[\\/:*?"<>|]/g, '_')
  return `日结对账_${safeStore}_${report.bizDate}.xlsx`
}

export function buildReconciliationSheets(report: ReconciliationReport): ExcelSheet[] {
  const summaryRows: Array<Record<string, string | number>> = report.summary.byMethod.map(
    (m) => ({
      支付方式: PAYMENT_METHOD_LABELS[m.paymentMethod],
      订单数: m.orderCount,
      应收合计: m.totalAmount,
      实收合计: m.receivedAmount,
      缺流水号笔数: m.missingChannelTxnCount,
    }),
  )
  summaryRows.push({
    支付方式: '合计',
    订单数: report.summary.orderCount,
    应收合计: report.summary.totalAmount,
    实收合计: report.summary.receivedAmount,
    缺流水号笔数: report.summary.missingChannelTxnCount,
  })

  const detailRows: Array<Record<string, string | number>> = report.rows.map((row) => ({
    订单号: row.orderNo,
    收款时间: row.paidAt ? beijingDateTime(new Date(row.paidAt)) : '',
    支付方式: row.paymentMethod ? PAYMENT_METHOD_LABELS[row.paymentMethod] : '',
    用餐方式: ORDER_DINE_TYPE_LABELS[row.dineType],
    桌号: row.tableNo ?? '',
    应收金额: row.totalAmount,
    实收金额: row.receivedAmount ?? '',
    找零: row.changeAmount ?? '',
    渠道流水号: row.channelTxnNo ?? '',
    流水号状态: txnState(row),
    收款人: row.paidByName ?? '',
    订单来源: ORDER_SOURCE_LABELS[row.source],
  }))

  return [
    {
      name: RECONCILIATION_SUMMARY_SHEET,
      headers: RECONCILIATION_SUMMARY_HEADERS,
      rows: summaryRows,
    },
    {
      name: RECONCILIATION_DETAIL_SHEET,
      headers: RECONCILIATION_DETAIL_HEADERS,
      rows: detailRows,
    },
  ]
}