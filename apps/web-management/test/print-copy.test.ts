import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8')

/**
 * 阶段 4：打印配置「复制到其他门店」入口口径。
 * - 只复制「已保存」配置（未保存修改不复制，按钮在 dirty 时禁用并说明原因）；
 * - 单店上下文里只有一家门店时不显示可复制对象（按钮禁用 + 原因）；
 * - 模板页整套覆盖（文案/份数/开关）；分厨路由按其设备编码映射到目标店同码设备；
 * - 逐店结果回执，失败不阻断其他门店。
 */
describe('打印模板页：复制到其他门店', () => {
  const view = read('modules/print/views/PrintTemplateView.vue')
  const dialog = read('modules/print/components/PrintCopyDialog.vue')

  it('入口：保存后才可复制，单店账号禁用并说明原因', () => {
    expect(view).toContain('复制到其他门店')
    expect(view).toContain(':disabled="saving || dirty || storeList.length < 2"')
    expect(view).toContain('请先保存本店配置，再复制到其他门店')
    expect(view).toContain('当前账号数据范围内只有一家门店')
    expect(view).toContain('<PrintCopyDialog')
  })

  it('复制内容取已保存快照（整店覆盖，含份数与独立单据开关）', () => {
    expect(view).toContain('const saved = savedSnapshot.value')
    for (const field of [
      'headerNote',
      'receiptFooter',
      'kitchenFooter',
      'receiptCopies',
      'kitchenCopies',
      'addTicketEnabled',
      'voidTicketEnabled',
      'precheckEnabled',
      'tableTicketEnabled',
    ]) {
      expect(view).toContain(`${field}: saved.${field}`)
    }
    expect(view).toContain('printApi.saveContentSettings')
  })

  it('弹窗：只列其他门店、顺序逐店执行、逐店回执（成功/部分/失败）', () => {
    expect(dialog).toContain('props.storeList.filter((s) => s.id !== props.sourceStoreId)')
    expect(dialog).toContain('for (const storeId of selected.value)')
    expect(dialog).toContain("state === 'partial'")
    expect(dialog).toContain("state === 'fail'")
    expect(dialog).toContain('按「整店覆盖」写入')
  })
})

describe('分厨路由页：复制到其他门店', () => {
  const view = read('modules/print/views/PrintRoutingView.vue')

  it('按设备编码映射（分类/单品跨店同 ID，打印机门店级不同 ID）', () => {
    expect(view).toContain('mapRoutingRulesByPrinterCode')
    expect(view).toContain('printApi.printers({ storeId: targetStoreId, kind: \'KITCHEN\'')
    expect(view).toContain('printApi.saveRouting({ storeId: targetStoreId, rules: plan.rules })')
    expect(view).toContain('skipped: plan.skipped.map')
    expect(view).toContain('plan.disabledPrinterCodes')
  })

  it('入口：保存后且确有规则才可复制', () => {
    expect(view).toContain(':disabled="saving || dirty || storeList.length < 2 || activeRuleCount === 0"')
    expect(view).toContain('本店还没有分厨规则可复制')
    expect(view).toContain('const rules = savedRules()')
  })
})
