import { describe, expect, it } from 'vitest'
import {
  deltaPoint,
  deltaPct,
  deltaTone,
  formatDeltaPct,
  formatDeltaPoint,
  previousRange,
} from '../src/shared/utils/kpi-delta'

/**
 * 报表环比口径护栏：
 * - 上期 ≤ 0 时不给涨跌百分比（避免「上期 0 → +∞」）；
 * - 比率类指标走百分点差（pp），不是百分比变化；
 * - 上一周期与本期等长并紧邻在前（含跨月/跨年边界）。
 */
describe('deltaPct', () => {
  it('常规涨跌保留 1 位小数', () => {
    expect(deltaPct(112.4, 100)).toBe(12.4)
    expect(deltaPct(96.8, 100)).toBe(-3.2)
    expect(deltaPct(100, 100)).toBe(0)
  })

  it('上期 ≤ 0 或非数字 → null（无基期，展示「—」）', () => {
    expect(deltaPct(100, 0)).toBeNull()
    expect(deltaPct(100, -5)).toBeNull()
    expect(deltaPct(Number.NaN, 100)).toBeNull()
    expect(deltaPct(100, Number.NaN)).toBeNull()
  })

  it('展示与方向', () => {
    expect(formatDeltaPct(12.4)).toBe('+12.4%')
    expect(formatDeltaPct(-3.2)).toBe('-3.2%')
    expect(formatDeltaPct(0)).toBe('0.0%')
    expect(formatDeltaPct(null)).toBe('—')
    expect(deltaTone(1)).toBe('up')
    expect(deltaTone(-1)).toBe('down')
    expect(deltaTone(0)).toBe('flat')
    expect(deltaTone(null)).toBe('none')
  })
})

describe('deltaPoint（百分点差）', () => {
  it('35.2% → 36.4% 是 +1.2pp，不是 +3.4%', () => {
    expect(deltaPoint(36.4, 35.2)).toBe(1.2)
    expect(formatDeltaPoint(1.2)).toBe('+1.2pp')
    expect(formatDeltaPoint(-0.8)).toBe('-0.8pp')
    expect(formatDeltaPoint(0)).toBe('0.0pp')
    expect(formatDeltaPoint(null)).toBe('—')
  })

  it('pp 允许基期为 0（比率从 0 起也是有效对比）', () => {
    expect(deltaPoint(2, 0)).toBe(2)
  })
})

describe('previousRange（上一等长周期）', () => {
  it('单日 → 前一天', () => {
    expect(previousRange('2026-12-25', '2026-12-25')).toEqual({
      startDate: '2026-12-24',
      endDate: '2026-12-24',
    })
  })

  it('30 天区间整体前移，跨月边界对齐', () => {
    expect(previousRange('2026-12-01', '2026-12-30')).toEqual({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    })
  })

  it('跨年区间', () => {
    expect(previousRange('2026-01-01', '2026-01-07')).toEqual({
      startDate: '2025-12-25',
      endDate: '2025-12-31',
    })
  })

  it('非法或倒挂区间返回 null', () => {
    expect(previousRange('2026-12-25', '2026-12-01')).toBeNull()
    expect(previousRange('not-a-date', '2026-12-01')).toBeNull()
  })
})
