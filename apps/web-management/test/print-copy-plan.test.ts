import { describe, expect, it } from 'vitest'
import { mapRoutingRulesByPrinterCode, describeRoutingRule } from '../src/modules/print/copy-plan'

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
