import { describe, expect, it } from 'vitest'
import { ORDER_SOURCE_LABELS, type ReconciliationReport } from '@restaurant/shared'
import {
  RECONCILIATION_DETAIL_HEADERS,
  RECONCILIATION_DETAIL_SHEET,
  RECONCILIATION_SUMMARY_HEADERS,
  RECONCILIATION_SUMMARY_SHEET,
  buildReconciliationSheets,
  reconciliationFileName,
} from '../src/modules/settlement/lib/reconciliation-export'

/** 轻量对账导出：汇总表 + 明细表字段映射、缺流水号标记与文件名清洗 */
const report: ReconciliationReport = {
  storeId: 'store-1',
  storeName: '光谷店',
  bizDate: '2026-12-28',
  settlementStatus: 'OPEN',
  lockedAt: null,
  lockedByName: null,
  rows: [
    {
      orderId: 'o1',
      orderNo: 'ORD-1',
      storeId: 'store-1',
      paidAt: '2026-12-28T04:05:00.000Z',
      paymentMethod: 'WECHAT',
      dineType: 'DINE_IN',
      tableNo: 'A1',
      source: 'STAFF',
      totalAmount: 88,
      receivedAmount: 88,
      changeAmount: 0,
      channelTxnNo: '4200001',
      missingChannelTxn: false,
      paidByName: '王强',
    },
    {
      orderId: 'o2',
      orderNo: 'ORD-2',
      storeId: 'store-1',
      paidAt: '2026-12-28T04:30:00.000Z',
      paymentMethod: 'WECHAT',
      dineType: 'TAKEOUT',
      tableNo: null,
      source: 'CUSTOMER_QR',
      totalAmount: 100,
      receivedAmount: 100,
      changeAmount: 0,
      channelTxnNo: null,
      missingChannelTxn: true,
      paidByName: '王强',
    },
    {
      orderId: 'o3',
      orderNo: 'ORD-3',
      storeId: 'store-1',
      paidAt: null,
      paymentMethod: 'CASH',
      dineType: 'DINE_IN',
      tableNo: 'B2',
      source: 'STAFF',
      totalAmount: 20,
      receivedAmount: 50,
      changeAmount: 30,
      channelTxnNo: null,
      missingChannelTxn: false,
      paidByName: '李四',
    },
    {
      orderId: 'o4',
      orderNo: 'ORD-4',
      storeId: 'store-1',
      paidAt: '2026-12-28T05:00:00.000Z',
      paymentMethod: 'OTHER',
      dineType: 'DINE_IN',
      tableNo: null,
      source: 'CUSTOMER_MINI',
      totalAmount: 10,
      receivedAmount: 10,
      changeAmount: 0,
      channelTxnNo: null,
      missingChannelTxn: false,
      paidByName: '李四',
    },
  ],
  summary: {
    orderCount: 4,
    totalAmount: 218,
    receivedAmount: 248,
    missingChannelTxnCount: 1,
    byMethod: [
      { paymentMethod: 'WECHAT', orderCount: 2, totalAmount: 188, receivedAmount: 188, missingChannelTxnCount: 1 },
      { paymentMethod: 'CASH', orderCount: 1, totalAmount: 20, receivedAmount: 50, missingChannelTxnCount: 0 },
      { paymentMethod: 'OTHER', orderCount: 1, totalAmount: 10, receivedAmount: 10, missingChannelTxnCount: 0 },
    ],
  },
}

describe('日结对账清单导出（xlsx 两个 sheet）', () => {
  const sheets = buildReconciliationSheets(report)

  it('生成「按支付方式汇总」与「收款明细」两张表', () => {
    expect(sheets.map((s) => s.name)).toEqual([RECONCILIATION_SUMMARY_SHEET, RECONCILIATION_DETAIL_SHEET])
    expect(sheets[0]!.headers).toEqual(RECONCILIATION_SUMMARY_HEADERS)
    expect(sheets[1]!.headers).toEqual(RECONCILIATION_DETAIL_HEADERS)
  })

  it('汇总表：按方式小计 + 合计行（金额保持数值，缺流水号笔数随之带出）', () => {
    const rows = sheets[0]!.rows
    expect(rows).toHaveLength(4)
    expect(rows[0]).toEqual({
      支付方式: '微信',
      订单数: 2,
      应收合计: 188,
      实收合计: 188,
      缺流水号笔数: 1,
    })
    expect(rows[2]).toMatchObject({ 支付方式: '其他', 订单数: 1, 应收合计: 10 })
    expect(rows[3]).toEqual({
      支付方式: '合计',
      订单数: 4,
      应收合计: 218,
      实收合计: 248,
      缺流水号笔数: 1,
    })
  })

  it('明细表：北京时间、支付方式中文、流水号状态（已登记/缺流水号/无需流水号为「—」）', () => {
    const rows = sheets[1]!.rows
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      订单号: 'ORD-1',
      收款时间: '2026-12-28 12:05',
      支付方式: '微信',
      用餐方式: '堂食',
      桌号: 'A1',
      应收金额: 88,
      实收金额: 88,
      找零: 0,
      渠道流水号: '4200001',
      流水号状态: '已登记',
      收款人: '王强',
      订单来源: ORDER_SOURCE_LABELS.STAFF,
    })
    expect(rows[1]).toMatchObject({
      订单号: 'ORD-2',
      用餐方式: '外带',
      桌号: '',
      渠道流水号: '',
      流水号状态: '缺流水号',
    })
    expect(rows[2]).toMatchObject({
      订单号: 'ORD-3',
      收款时间: '',
      支付方式: '现金',
      实收金额: 50,
      找零: 30,
      流水号状态: '—',
    })
    expect(rows[3]).toMatchObject({ 支付方式: '其他', 流水号状态: '—' })
  })

  it('每行都带齐表头对应的键（exportExcel 按 headers 取值不会漏列）', () => {
    for (const sheet of sheets) {
      for (const row of sheet.rows) {
        expect(Object.keys(row).sort()).toEqual([...sheet.headers].sort())
      }
    }
  })

  it('文件名带门店与营业日，并清洗 Windows 非法字符', () => {
    expect(reconciliationFileName(report)).toBe('日结对账_光谷店_2026-12-28.xlsx')
    expect(reconciliationFileName({ storeName: 'A/B店:1', bizDate: '2026-01-01' })).toBe(
      '日结对账_A_B店_1_2026-01-01.xlsx',
    )
  })
})