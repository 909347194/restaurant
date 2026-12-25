/** 各页面共享的 ECharts option 生成器：口径统一、配色统一，避免页面里散落图表配置。 */
import type { EChartsCoreOption } from './chart-utils'
import { chartColors, lineSeriesBase } from './chart-utils'

const axisLabel = { color: '#8b8f9a', fontSize: 11 }
const splitLine = { lineStyle: { color: 'rgba(128,128,128,0.12)' } }

/** 销售额趋势折线图：X 轴为日/月/年标签，单指标。 */
export function trendOption(points: Array<{ label: string; totalAmount: number }>): EChartsCoreOption {
  const colors = chartColors()
  return {
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => `¥${Number(v).toFixed(2)}` },
    grid: { left: 56, right: 16, top: 24, bottom: 28 },
    xAxis: {
      type: 'category',
      data: points.map((p) => p.label),
      boundaryGap: false,
      axisLabel: { ...axisLabel, rotate: points.length > 12 ? 30 : 0 },
      axisLine: { lineStyle: { color: 'rgba(128,128,128,0.25)' } },
    },
    yAxis: { type: 'value', axisLabel: { ...axisLabel, formatter: (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(0)}万` : String(v)) }, splitLine },
    series: [
      {
        ...lineSeriesBase(colors[0]!),
        name: '销售额',
        data: points.map((p) => p.totalAmount),
      },
    ],
  }
}

/** 成本分析趋势：净销售额 vs 食材成本双线；人员成本按区间自然日分摊，不画进趋势线。 */
export function costTrendOption(
  points: Array<{ label: string; netAmount: number; goodsCost: number; laborCost?: number }>,
): EChartsCoreOption {
  const colors = chartColors()
  const hasLabor = points.some((p) => typeof p.laborCost === 'number')
  return {
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => `¥${Number(v).toFixed(2)}` },
    legend: { data: hasLabor ? ['净销售额', '食材成本', '人员成本'] : ['净销售额', '食材成本'], top: 0 },
    grid: { left: 56, right: 16, top: 36, bottom: 28 },
    xAxis: {
      type: 'category',
      data: points.map((p) => p.label),
      boundaryGap: false,
      axisLabel: { ...axisLabel, rotate: points.length > 12 ? 30 : 0 },
      axisLine: { lineStyle: { color: 'rgba(128,128,128,0.25)' } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { ...axisLabel, formatter: (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(0)}万` : String(v)) },
      splitLine,
    },
    series: [
      { ...lineSeriesBase(colors[0]!), name: '净销售额', data: points.map((p) => p.netAmount) },
      { ...lineSeriesBase(colors[1]!), name: '食材成本', data: points.map((p) => p.goodsCost) },
      // 人员成本按「月薪合计 ÷ 30」日均线：桌面看板看「销售额能不能盖住食材+人工」两条线一起看
      ...(hasLabor
        ? [{ ...lineSeriesBase(colors[2]!), name: '人员成本', data: points.map((p) => p.laborCost ?? 0) }]
        : []),
    ],
  }
}

/** 资金日报净额趋势折线图：按北京自然日汇总当前可见门店。 */
export function netTrendOption(points: Array<{ date: string; netAmount: number }>): EChartsCoreOption {
  const colors = chartColors()
  return {
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => `¥${Number(v).toFixed(2)}` },
    grid: { left: 56, right: 16, top: 24, bottom: 28 },
    xAxis: {
      type: 'category',
      data: points.map((p) => p.date),
      boundaryGap: false,
      axisLabel: { ...axisLabel, rotate: points.length > 12 ? 30 : 0 },
      axisLine: { lineStyle: { color: 'rgba(128,128,128,0.25)' } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { ...axisLabel, formatter: (v: number) => (Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(0)}万` : String(v)) },
      splitLine,
    },
    series: [
      {
        ...lineSeriesBase(colors[1]!),
        name: '净销售额',
        data: points.map((p) => p.netAmount),
      },
    ],
  }
}

/** 门店销售额柱状图：门店名短、数量少时最直观；从 0 起保证比例不失真。 */
export function storeBarOption(rows: Array<{ storeName: string; totalAmount: number }>): EChartsCoreOption {
  const colors = chartColors()
  return {
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => `¥${Number(v).toFixed(2)}` },
    grid: { left: 56, right: 16, top: 24, bottom: 40 },
    xAxis: { type: 'category', data: rows.map((r) => r.storeName), axisLabel: { ...axisLabel, rotate: rows.length > 5 ? 20 : 0 } },
    yAxis: { type: 'value', axisLabel: { ...axisLabel, formatter: (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(0)}万` : String(v)) }, splitLine },
    series: [
      {
        type: 'bar',
        name: '销售额',
        data: rows.map((r) => r.totalAmount),
        barMaxWidth: 40,
        itemStyle: { color: colors[0]!, borderRadius: [4, 4, 0, 0] },
      },
    ],
  }
}

/** 门店销售额占比环形图：类别少（≤6）用环形，中间显示总额。 */
export function storePieOption(rows: Array<{ storeName: string; totalAmount: number }>, total: number): EChartsCoreOption {
  const colors = chartColors()
  return {
    tooltip: { trigger: 'item', formatter: (p: { name: string; value: number; percent: number }) => `${p.name}<br/>¥${p.value.toFixed(2)}（${p.percent}%）` },
    legend: { bottom: 0, textStyle: { color: '#8b8f9a', fontSize: 11 } },
    graphic: [
      { type: 'text', left: 'center', top: '42%', style: { text: `¥${(total / 10000).toFixed(1)}万`, fill: '#8b8f9a', fontSize: 13 } },
      { type: 'text', left: 'center', top: '52%', style: { text: '总营收', fill: '#8b8f9a', fontSize: 11 } },
    ],
    series: [
      {
        type: 'pie',
        radius: ['45%', '68%'],
        center: ['50%', '47%'],
        avoidLabelOverlap: true,
        label: { show: false },
        itemStyle: { borderColor: 'transparent', borderWidth: 2 },
        data: rows.map((r, i) => ({ name: r.storeName, value: r.totalAmount, itemStyle: { color: colors[i % colors.length] } })),
      },
    ],
  }
}

/** 商品销售额 TOP 条形图：横向排列，类别名完整显示。 */
export function goodsTopBarOption(rows: Array<{ goodsName: string; lineAmount: number }>): EChartsCoreOption {
  const colors = chartColors()
  const top = [...rows].sort((a, b) => b.lineAmount - a.lineAmount).slice(0, 10).reverse()
  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v: unknown) => `¥${Number(v).toFixed(2)}` },
    grid: { left: 96, right: 24, top: 12, bottom: 24 },
    xAxis: { type: 'value', axisLabel: { ...axisLabel, formatter: (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(0)}万` : String(v)) }, splitLine },
    yAxis: { type: 'category', data: top.map((r) => r.goodsName), axisLabel: { ...axisLabel, width: 88, overflow: 'truncate' } },
    series: [
      {
        type: 'bar',
        name: '销售额',
        data: top.map((r) => r.lineAmount),
        barMaxWidth: 20,
        itemStyle: { color: colors[1]!, borderRadius: [0, 4, 4, 0] },
      },
    ],
  }
}
