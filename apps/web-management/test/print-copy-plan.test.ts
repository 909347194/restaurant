import { describe, expect, it } from 'vitest'
import {
  copyErrorToRow,
  copyOutcomeToRow,
  describeRoutingRule,
  mapRoutingRulesByPrinterCode,
  routingCopyBlockReason,
  summarizeCopyRows,
} from '../src/modules/print/copy-plan'

/**
 * 打印配置复制到其他门店的纯逻辑：
 * - 分类 / 单品是总部主数据（跨店同 ID），打印设备是门店级资源（同码不同 ID）；
 * - 所以规则复制必须按「设备编码」映射，缺设备 / 非后厨机跳过并说明，停用的写入但提示。
 * 这几个用例就是这条口径的护栏：源店与目标店的同码设备 ID 不同时，写入目标店的必须是目标店 ID。
 */
const SOURCE_PRINTERS = [
  { id: 'src-hot', code: 'K-HOT', kind: 'KITCHEN', status: 'ENABLED' },
  { id: 'src-cold', code: 'K-COLD', kind: 'KITCHEN', status: 'ENABLED' },
  { id: 'src-front', code: 'F-01', kind: 'FRONT', status: 'ENABLED' },
]
const TARGET_PRINTERS = [
  { id: 'dst-hot', code: 'K-HOT', kind: 'KITCHEN', status: 'ENABLED' },
  { id: 'dst-cold', code: 'K-COLD', kind: 'KITCHEN', status: 'DISABLED' },
  { id: 'dst-front', code: 'F-01', kind: 'FRONT', status: 'ENABLED' },
]

const RULES = [
  { scope: 'CATEGORY' as const, categoryId: 'cat-hot', printerId: 'src-hot' },
  { scope: 'GOODS' as const, goodsId: 'goods-cold', printerId: 'src-cold' },
]

describe('分厨规则跨店复制：按设备编码映射', () => {
  it('同码设备映射到目标店 ID（不照搬来源店 printerId）', () => {
    const plan = mapRoutingRulesByPrinterCode({
      rules: RULES,
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: TARGET_PRINTERS,
    })
    expect(plan.rules).toEqual([
      { scope: 'CATEGORY', categoryId: 'cat-hot', printerId: 'dst-hot' },
      { scope: 'GOODS', goodsId: 'goods-cold', printerId: 'dst-cold' },
    ])
    expect(plan.skipped).toHaveLength(0)
    // 目标店 K-COLD 已停用：规则仍写入（启用后生效），但要回执提示
    expect(plan.disabledPrinterCodes).toEqual(['K-COLD'])
  })

  it('目标店缺同码设备时跳过并给出可读原因，其余规则照常复制', () => {
    const plan = mapRoutingRulesByPrinterCode({
      rules: RULES,
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: [{ id: 'dst-hot', code: 'K-HOT', kind: 'KITCHEN', status: 'ENABLED' }],
      names: { goodsNames: new Map([['goods-cold', '拍黄瓜']]) },
    })
    expect(plan.rules).toEqual([{ scope: 'CATEGORY', categoryId: 'cat-hot', printerId: 'dst-hot' }])
    expect(plan.skipped).toEqual([
      { label: '单品「拍黄瓜」', reason: '目标店没有编码为 K-COLD 的后厨打印机' },
    ])
  })

  it('目标店同码设备不是后厨机 / 来源设备已删除：都跳过，不静默写错设备', () => {
    const wrongKind = mapRoutingRulesByPrinterCode({
      rules: [{ scope: 'CATEGORY', categoryId: 'cat-hot', printerId: 'src-hot' }],
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: [{ id: 'dst-front', code: 'K-HOT', kind: 'FRONT', status: 'ENABLED' }],
    })
    expect(wrongKind.rules).toHaveLength(0)
    expect(wrongKind.skipped[0]?.reason).toContain('不是后厨厨单设备')

    const missingSource = mapRoutingRulesByPrinterCode({
      rules: [{ scope: 'CATEGORY', categoryId: 'cat-hot', printerId: 'gone' }],
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: TARGET_PRINTERS,
    })
    expect(missingSource.rules).toHaveLength(0)
    expect(missingSource.skipped[0]?.reason).toContain('来源店找不到该打印设备')
  })

  it('规则可读名：有名称表用名称，缺名称退回 ID', () => {
    const names = { categoryNames: new Map([['cat-hot', '热菜']]) }
    expect(describeRoutingRule(RULES[0]!, names)).toBe('分类「热菜」')
    expect(describeRoutingRule(RULES[0]!, {})).toBe('分类「cat-hot」')
  })
})

describe('写入拦截：不能把目标店配置清空', () => {
  it('全部规则跳过时给出中止原因（否则整店覆盖会清空目标店原配置）', () => {
    const plan = mapRoutingRulesByPrinterCode({
      rules: RULES,
      sourcePrinters: SOURCE_PRINTERS,
      // 目标店还是新店：一台设备都没配
      targetPrinters: [],
    })
    expect(plan.rules).toHaveLength(0)
    const blocked = routingCopyBlockReason(plan)
    expect(blocked).toContain('目标店没有可映射的后厨设备')
    expect(blocked).toContain('未改动该店原有分厨配置')
    // 2 条以内全列，不做省略
    expect(blocked).toContain('分类「cat-hot」')
    expect(blocked).toContain('单品「goods-cold」')
    expect(blocked).not.toContain('…')
  })

  it('跳过超过 2 条时只列前两条并给出总条数', () => {
    const plan = mapRoutingRulesByPrinterCode({
      rules: [...RULES, { scope: 'GOODS' as const, goodsId: 'goods-x', printerId: 'gone' }],
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: [],
    })
    const blocked = routingCopyBlockReason(plan)
    expect(blocked).toContain('…等 3 条')
  })

  it('有规则可写时放行；来源店本来没有规则也给原因', () => {
    const ok = mapRoutingRulesByPrinterCode({
      rules: RULES,
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: TARGET_PRINTERS,
    })
    expect(routingCopyBlockReason(ok)).toBeNull()

    const empty = mapRoutingRulesByPrinterCode({
      rules: [],
      sourcePrinters: SOURCE_PRINTERS,
      targetPrinters: TARGET_PRINTERS,
    })
    expect(routingCopyBlockReason(empty)).toBe('本店没有可复制的分厨规则')
  })
})

describe('复制弹窗的逐店回执与汇总', () => {
  it('无跳过 = 成功；有跳过 = 部分（不能让「成功」掩盖规则丢失）', () => {
    expect(copyOutcomeToRow(undefined)).toEqual({ state: 'ok', message: '已复制' })
    expect(copyOutcomeToRow({ skipped: [] })).toEqual({ state: 'ok', message: '已复制' })
    const partial = copyOutcomeToRow({ skipped: ['分类「热菜」：目标店没有编码为 K-HOT 的后厨打印机'] })
    expect(partial.state).toBe('partial')
    expect(partial.message).toContain('跳过 1 条')
  })

  it('跳过清单截断到 2 条，note（设备停用）不能被丢掉', () => {
    const row = copyOutcomeToRow({
      skipped: ['a', 'b', 'c'],
      note: '目标店设备 K-COLD 已停用，启用后才出纸',
    })
    expect(row.message).toContain('a；b…')
    expect(row.message).toContain('已停用，启用后才出纸')
  })

  it('失败回执取 Error.message，未知错误给兜底文案', () => {
    expect(copyErrorToRow(new Error('目标店没有可映射的后厨设备'))).toEqual({
      state: 'fail',
      message: '目标店没有可映射的后厨设备',
    })
    expect(copyErrorToRow('boom')).toEqual({ state: 'fail', message: '复制失败，请重试' })
  })

  it('汇总 toast：全成功 / 有部分 / 有失败三种口径', () => {
    expect(summarizeCopyRows([])).toBeNull()
    expect(
      summarizeCopyRows([
        { state: 'ok', message: '' },
        { state: 'ok', message: '' },
      ]),
    ).toMatchObject({ tone: 'success', ok: 2, partial: 0, fail: 0, message: '已复制到 2 家门店' })
    expect(
      summarizeCopyRows([
        { state: 'ok', message: '' },
        { state: 'partial', message: '' },
      ]),
    ).toMatchObject({ tone: 'warning', message: '1 家门店完整复制，1 家部分复制（见回执）' })
    expect(
      summarizeCopyRows([
        { state: 'ok', message: '' },
        { state: 'partial', message: '' },
        { state: 'fail', message: '' },
      ]),
    ).toMatchObject({ tone: 'error', message: '2 家已写入，1 家失败（见回执）' })
    // 全部失败时不说「0 家已写入」
    expect(summarizeCopyRows([{ state: 'fail', message: '' }])).toMatchObject({
      tone: 'error',
      fail: 1,
      message: '1 家失败（见回执）',
    })
  })
})
