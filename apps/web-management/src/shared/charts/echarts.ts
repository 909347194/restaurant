/**
 * ECharts 模块化注册：只引入项目用到的折线/柱状/饼图与配套组件，控制包体积。
 * 主题色从 CSS 变量（--chart-1..5）读取，与 shadcn 设计令牌协调；canvas 不支持 oklch，故用 hex 令牌。
 */
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsCoreOption } from 'echarts/core'

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer,
])

export { echarts }
export type { EChartsCoreOption }

/** 读取图表色板；SSR/测试环境无 getComputedStyle 时回退到内置色。 */
export function chartColors(): string[] {
  const fallback = ['#4f6ef7', '#22a39f', '#f5a524', '#ef5a6d', '#8b5cf6']
  if (typeof window === 'undefined') return fallback
  const cs = getComputedStyle(document.documentElement)
  return [1, 2, 3, 4, 5].map((i) => cs.getPropertyValue(`--chart-${i}`).trim() || fallback[i - 1]!)
}

/** 折线图通用配色与网格基准，避免各页面重复配置。 */
export function lineSeriesBase(color: string) {
  return {
    type: 'line' as const,
    smooth: true,
    symbol: 'circle',
    symbolSize: 6,
    lineStyle: { width: 2.5, color },
    itemStyle: { color },
    areaStyle: { color, opacity: 0.08 },
  }
}
