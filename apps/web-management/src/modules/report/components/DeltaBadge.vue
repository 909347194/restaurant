<script setup lang="ts">
/**
 * KPI 环比徽标：把「本期值」和「上一等长周期同指标」交给它，渲染小徽标。
 *
 * - `unit="pct"`（默认）：相对变化，+12.4% / -3.2%；上期 ≤ 0 时显示「—」（无基期）；
 * - `unit="pp"`：比率类指标的百分点差，+1.2pp / -0.8pp（35.2% → 36.4% 是 +1.2pp）；
 * - `inverse`：下降才是好事（成本率、退款率），用于交换涨跌配色；
 * - `pending`：上期还在请求时显示「…」，不能用「—」冒充「没有基期」；
 * - 悬停 title 给出上期数值与上期区间，避免「%」脱离基期被误读。
 */
import { computed } from 'vue'
import {
  deltaPoint,
  deltaPct,
  deltaTone,
  formatDeltaPct,
  formatDeltaPoint,
} from '@/shared/utils/kpi-delta'

const props = withDefaults(
  defineProps<{
    current: number
    previous?: number | null
    unit?: 'pct' | 'pp'
    /** 该指标下降是正向（成本率类） */
    inverse?: boolean
    label?: string
    /** 上期数值的展示文案（货币 / 计数），用于 title */
    previousText?: string
    /** 上期区间，如「2026-11-25 ~ 2026-12-24」 */
    range?: string
    /** 上期请求中：显示「…」而不是「—」 */
    pending?: boolean
  }>(),
  { unit: 'pct', inverse: false, label: '环比上期' },
)

const value = computed<number | null>(() => {
  const previous = props.previous
  if (previous === null || previous === undefined) return null
  return props.unit === 'pp' ? deltaPoint(props.current, previous) : deltaPct(props.current, previous)
})

const text = computed(() => {
  if (props.pending) return '…'
  return props.unit === 'pp' ? formatDeltaPoint(value.value) : formatDeltaPct(value.value)
})

/** 箭头反映**方向**（涨/跌），颜色反映**好坏**（inverse 指标下降是好事）——两者不能混用，
 * 否则会出现「▲-208.7pp」这种自相矛盾的展示（成本率下降是利好，但数字是负的）。 */
const direction = computed(() => (props.pending ? 'none' : deltaTone(value.value)))

const tone = computed(() => {
  if (props.pending) return 'none'
  const direction = deltaTone(value.value)
  if (direction === 'up' || direction === 'down') {
    const good = props.inverse ? direction === 'down' : direction === 'up'
    return good ? 'good' : 'bad'
  }
  return direction
})

const title = computed(() => {
  const base = props.range ? `${props.label}（${props.range}）` : props.label
  if (props.pending) return `${base}：正在获取上期数据`
  if (props.previous === null || props.previous === undefined) return `${base}：无对比期数据`
  const previous = props.previousText ?? String(props.previous)
  if (value.value === null) return `${base}：上期 ${previous}，上期无有效基期，不计算环比率`
  return `${base}：上期 ${previous}，变化 ${text.value}`
})
</script>

<template>
  <span
    class="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs font-medium tabular-nums"
    :class="{
      'bg-emerald-50 text-emerald-700': tone === 'good',
      'bg-rose-50 text-rose-700': tone === 'bad',
      'bg-muted text-muted-foreground': tone === 'flat' || tone === 'none',
    }"
    :title="title"
  >
    <span v-if="direction === 'up'">▲</span>
    <span v-else-if="direction === 'down'">▼</span>
    <span>{{ text }}</span>
  </span>
</template>
