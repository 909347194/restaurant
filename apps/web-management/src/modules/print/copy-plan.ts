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

/**
 * 写入前的拦截条件：**一条规则都映射不出来时必须中止**。
 *
 * 后端 `/print/routing` 是整店覆盖语义，写 `rules: []` = 清空该店全部分厨规则。
 * 目标店还没配同码设备（新店最常见）时，所有规则都会跳过——此时若照常 PUT，
 * 会把目标店原有配置静默清空，还回执「已写入」。所以这里返回中止原因，由调用方抛错、不发起写入。
 */
export function routingCopyBlockReason(plan: RoutingCopyPlan): string | null {
  if (plan.rules.length > 0) return null
  if (plan.skipped.length === 0) return '本店没有可复制的分厨规则'
  const detail = plan.skipped
    .slice(0, 2)
    .map((item) => `${item.label}（${item.reason}）`)
    .join('；')
  const more = plan.skipped.length > 2 ? `…等 ${plan.skipped.length} 条` : ''
  return `目标店没有可映射的后厨设备：${detail}${more}。已跳过写入，未改动该店原有分厨配置`
}

// ---------- 复制弹窗的逐店结果与汇总（纯函数，弹窗只负责渲染） ----------

/** 单店复制执行器的返回：跳过清单 + 附加提示（如设备停用） */
export interface CopyOutcome {
  skipped?: string[]
  note?: string
}

export type CopyRowState = 'idle' | 'running' | 'ok' | 'partial' | 'fail'

export interface CopyRow {
  state: CopyRowState
  message: string
}

/** 单店结果 → 回执行（跳过 1 条也算「部分」，避免「成功」掩盖规则丢失） */
export function copyOutcomeToRow(outcome: CopyOutcome | void | null | undefined): CopyRow {
  const skipped = outcome?.skipped ?? []
  if (skipped.length === 0) return { state: 'ok', message: outcome?.note ?? '已复制' }
  const head = skipped.slice(0, 2).join('；')
  const more = skipped.length > 2 ? '…' : ''
  // 有 note（例如目标店设备停用）时附在后面，别让提示互相覆盖
  const note = outcome?.note ? `；${outcome.note}` : ''
  return { state: 'partial', message: `已写入，跳过 ${skipped.length} 条：${head}${more}${note}` }
}

/** 单店失败 → 回执行（优先用 Error.message，否则给通用文案） */
export function copyErrorToRow(error: unknown): CopyRow {
  const message =
    error instanceof Error && error.message ? error.message : '复制失败，请重试'
  return { state: 'fail', message }
}

export interface CopySummary {
  ok: number
  partial: number
  fail: number
  tone: 'success' | 'warning' | 'error'
  message: string
}

/** 汇总回执 → 一次 toast 文案（全部成功 / 有部分 / 有失败三种口径） */
export function summarizeCopyRows(rows: readonly CopyRow[]): CopySummary | null {
  const ok = rows.filter((r) => r.state === 'ok').length
  const partial = rows.filter((r) => r.state === 'partial').length
  const fail = rows.filter((r) => r.state === 'fail').length
  if (ok + partial + fail === 0) return null
  if (fail === 0 && partial === 0) {
    return { ok, partial, fail, tone: 'success', message: `已复制到 ${ok} 家门店` }
  }
  if (fail === 0) {
    return {
      ok,
      partial,
      fail,
      tone: 'warning',
      message: `${ok} 家门店完整复制，${partial} 家部分复制（见回执）`,
    }
  }
  // 全军覆没时不说「0 家已写入」，那种文案读起来像系统出错
  const written = ok + partial
  return {
    ok,
    partial,
    fail,
    tone: 'error',
    message: written > 0 ? `${written} 家已写入，${fail} 家失败（见回执）` : `${fail} 家失败（见回执）`,
  }
}
