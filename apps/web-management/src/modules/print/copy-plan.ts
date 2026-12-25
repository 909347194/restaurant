/**
 * 打印配置「复制到其他门店」的纯逻辑（可单测，不碰网络）。
 *
 * 为什么不能直接照搬 ID：
 * - 打印设备（`/print/printers`）是**门店级**资源，同一台物理机在不同门店是不同记录、不同 ID；
 *   直接把 A 店的 printerId 写到 B 店的分厨规则里会被后端拒绝（「打印机不属于该门店」）。
 *   这里按**设备编码 code** 做跨店映射：编码是门店内唯一、跨店同码代表同一台机器（分店复制配置的通行做法）。
 * - 分类（categories）与商品（goods）是总部主数据、跨店同一 ID，无需映射。
 *
 * 复制语义（与页面保存一致，整店覆盖）：
 * - 目标店缺同码设备 / 设备不是后厨机 → 跳过该规则并在回执里说明原因，不静默丢；
 * - 目标店同码设备已停用 → 仍然写入（规则保留，设备启用即生效），但回执提示需要先启用。
 */

import type { PrintRoutingRuleInput } from '@restaurant/shared'

/** 复制时需要的设备最小字段（来源店 / 目标店同一形状） */
export interface PrinterRef {
  id: string
  code: string
  kind?: string
  status?: string
}

export interface SkippedRule {
  /** 人类可读的规则说明（如「分类 热菜」「单品 拍黄瓜」），用于回执 */
  label: string
  reason: string
}

export interface RoutingCopyPlan {
  rules: PrintRoutingRuleInput[]
  skipped: SkippedRule[]
  /** 目标店同码但已停用的设备编码（已写入规则，但不会出纸） */
  disabledPrinterCodes: string[]
}

/** 规则的可读名：调用方传入分类/单品名称表，取不到就退回 ID */
export function describeRoutingRule(
  rule: PrintRoutingRuleInput,
  names: { categoryNames?: Map<string, string>; goodsNames?: Map<string, string> },
): string {
  if (rule.scope === 'CATEGORY') {
    return `分类「${names.categoryNames?.get(rule.categoryId) ?? rule.categoryId}」`
  }
  return `单品「${names.goodsNames?.get(rule.goodsId) ?? rule.goodsId}」`
}

/**
 * 把来源店的分厨规则按设备编码映射到目标店：
 * 返回可直接 PUT 给目标店的规则（printerId 已换成目标店设备 ID）与跳过清单。
 */
export function mapRoutingRulesByPrinterCode(input: {
  rules: PrintRoutingRuleInput[]
  sourcePrinters: PrinterRef[]
  targetPrinters: PrinterRef[]
  names?: { categoryNames?: Map<string, string>; goodsNames?: Map<string, string> }
}): RoutingCopyPlan {
  const sourceCodeById = new Map(input.sourcePrinters.map((p) => [p.id, p.code]))
  const targetByCode = new Map(input.targetPrinters.map((p) => [p.code, p]))
  const rules: PrintRoutingRuleInput[] = []
  const skipped: SkippedRule[] = []
  const disabled = new Set<string>()

  for (const rule of input.rules) {
    const label = describeRoutingRule(rule, input.names ?? {})
    const code = sourceCodeById.get(rule.printerId)
    if (!code) {
      skipped.push({ label, reason: '来源店找不到该打印设备（可能已删除）' })
      continue
    }
    const target = targetByCode.get(code)
    if (!target) {
      skipped.push({ label, reason: `目标店没有编码为 ${code} 的后厨打印机` })
      continue
    }
    if (target.kind && target.kind !== 'KITCHEN') {
      skipped.push({ label, reason: `目标店 ${code} 不是后厨厨单设备` })
      continue
    }
    if (target.status === 'DISABLED') disabled.add(code)
    if (rule.scope === 'CATEGORY') {
      rules.push({ scope: 'CATEGORY', categoryId: rule.categoryId, printerId: target.id })
    } else {
      rules.push({ scope: 'GOODS', goodsId: rule.goodsId, printerId: target.id })
    }
  }

  return { rules, skipped, disabledPrinterCodes: [...disabled].sort() }
}
