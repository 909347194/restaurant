import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8')

/**
 * 阶段 5：三张报表页的环比徽标口径（源码断言）。
 * - 都复用 `previousRange` 求上期区间，再以同样筛选条件请求一次，不改后端报表口径；
 * - 上期无基期时徽标显示「—」（由 DeltaBadge 内部保证，见 kpi-delta.test.ts）；
 * - 成本率用百分点差（pp），成本/退款/折扣类指标「下降才是好事」用 inverse 着色。
 */
describe('销售报表环比', () => {
  const view = read('modules/report/views/ReportView.vue')

  it('按上一等长周期二次请求，关键条件（门店/粒度）保持一致', () => {
    expect(view).toContain("import { previousRange } from '@/shared/utils/kpi-delta'")
    expect(view).toContain('const prevRange = computed(() => previousRange(startDate.value, endDate.value))')
    expect(view).toContain('startDate: prevRange.value!.startDate')
    expect(view).toContain('granularity: granularity.value')
    expect(view).toContain('enabled: computed(() => prevRange.value !== null)')
  })

  it('订单数/原始销售额/退款/折扣/净销售额/客单价都有徽标，退款与折扣按「降是好事」着色', () => {
    for (const metric of [
      'orderCount',
      'totalAmount',
      'refundAmount',
      'discountAmount',
      'netAmount',
      'averageOrderAmount',
    ]) {
      expect(view).toContain(`:current="data.summary.${metric}"`)
    }
    expect(view.match(/inverse/g)?.length).toBe(2)
  })
})

describe('资金日报环比', () => {
  const view = read('modules/report/views/FundsDailyView.vue')

  it('单日默认取前一天，六张 KPI 卡都带徽标', () => {
    expect(view).toContain('previousRange(startDate.value, endDate.value)')
    expect(view).toContain("'funds-daily-report-prev'")
    for (const metric of ['orderCount', 'grossAmount', 'refundAmount', 'discountAmount', 'netAmount']) {
      expect(view).toContain(`:current="data.summary.${metric}"`)
    }
  })
})

describe('成本分析环比', () => {
  const view = read('modules/report/views/CostView.vue')

  it('成本率用百分点差（pp）+ 下降为好；成本类指标 inverse', () => {
    expect(view).toContain("'cost-report-prev'")
    expect(view).toContain(':current="data.summary.costRate"')
    expect(view).toContain('unit="pp"')
    expect(view).toMatch(/costRate[^>]*unit="pp" inverse/)
    expect(view).toMatch(/goodsCost[^>]*inverse|inverse[^>]*goodsCost/)
    expect(view).toMatch(/laborCost[^>]*inverse|inverse[^>]*laborCost/)
  })
})

describe('成本分析人员成本口径', () => {
  const view = read('modules/report/views/CostView.vue')

  it('金额卡与比率卡分两行：食材率 / 人工率 / FL 成本率', () => {
    expect(view).toContain('data.summary.foodCostRate')
    expect(view).toContain('data.summary.laborRate')
    expect(view).toContain('data.summary.costRate')
    expect(view).toContain('食材成本率')
    expect(view).toContain('人工成本率')
    expect(view).toContain('FL 比率')
  })

  it('人员成本卡标注折算基数与天数，不让人误以为是整月工资', () => {
    expect(view).toContain('COST_DAYS_PER_MONTH')
    expect(view).toContain('laborBasis')
    expect(view).toContain('月薪合计')
  })

  it('门店对比与导出都带三率列，成本率标注为 FL；净额为 0 时比率显示「—」', () => {
    expect(view).toContain('{{ showRate(s.netAmount, s.foodCostRate) }}')
    expect(view).toContain('{{ showRate(s.netAmount, s.laborRate) }}')
    expect(view).toContain('{{ showRate(s.netAmount, s.costRate) }}')
    expect(view).toContain("'食材率(%)': s.foodCostRate")
    expect(view).toContain("'人工率(%)': s.laborRate")
  })
})

describe('门店独立核算 / 总部合并', () => {
  const view = read('modules/report/views/CostView.vue')

  it('不选门店走合并口径，选门店切到该店独立核算（读 byStore 那一行，不用 summary）', () => {
    expect(view).toContain('data.value?.byStore.find((r) => r.storeId === id)')
    expect(view).toContain('selectedStore.value ?? data.value?.summary')
    expect(view).toContain('单店独立核算')
    expect(view).toContain('合并口径')
  })

  it('损益表分层清楚，且明确止于贡献毛利（不冒充净利）', () => {
    for (const label of [
      '营业额（已收款订单）',
      '退款 / 退菜',
      '折扣',
      '净收入',
      '食材成本（实际耗用）',
      '其中：销售耗用',
      '其中：盘盈亏（损耗）',
      '人工成本',
      '贡献毛利',
    ]) {
      expect(view).toContain(`label: '${label}'`)
    }
    expect(view).toContain('不等于门店净利润')
  })

  it('人效与门店排名：人数、人均产出、贡献毛利率排名', () => {
    expect(view).toContain('人均产出')
    expect(view).toContain('storeRanking')
    expect(view).toContain('门店在职人数')
  })
})

describe('食材成本与库存对账（实际耗用口径）', () => {
  const view = read('modules/report/views/CostView.vue')

  it('按 期初 + 采购 − 期末 = 实际耗用 对账，并允许 ±0.05 元舍入差', () => {
    expect(view).toContain('p.openingInventory + p.purchaseAmount - p.closingInventory')
    expect(view).toContain('Math.abs(diff) <= 0.05')
    expect(view).toContain('已对平')
    expect(view).toContain('期初库存金额')
    expect(view).toContain('采购入库金额')
    expect(view).toContain('期末库存金额')
  })

  it('展示损耗率与库存周转天数；没盘点过显示「未盘点」而不是 0%（没盘账 ≠ 零损耗）', () => {
    expect(view).toContain('row.countAdjustCount === 0 ? \'未盘点\' : showRate(row.netAmount, row.wasteRate)')
    expect(view).toContain('data.summary.inventoryTurnoverDays')
    expect(view).toContain('countAdjustCount === 0')
    expect(view).toContain('wasteText(data.summary)')
    expect(view).toContain('wasteText(s)')
    expect(view).toContain('损耗率')
    expect(view).toContain('库存周转天数')
  })

  it('成本趋势图加人员成本线（FL 两条线一起看），门店表补损耗率与周转列', () => {
    const options = read('shared/charts/options.ts')
    expect(options).toContain("name: '人员成本'")
    expect(options).toContain('hasLabor')
    expect(view).toContain('wasteText(s)')
    expect(view).toContain('s.inventoryTurnoverDays')
  })
})

describe('DeltaBadge', () => {
  const badge = read('modules/report/components/DeltaBadge.vue')

  it('无基期显示「—」、inverse 交换涨跌配色、title 带上期数值与区间', () => {
    expect(badge).toContain('formatDeltaPct')
    expect(badge).toContain('formatDeltaPoint')
    expect(badge).toContain('props.inverse ? direction === \'down\' : direction === \'up\'')
    expect(badge).toContain('上期 ${previous}')
    expect(badge).toContain('无对比期数据')
  })
})
