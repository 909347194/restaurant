/**
 * 图表纯工具：不 import echarts 运行时，只暴露 option 类型与配色小函数。
 *
 * 为什么单独成文件：option 生成器（options.ts）本不需要 echarts 库，
 * 若仍从 echarts.ts 导入，任何引用 options.ts 的页面都会把 echarts 拉进静态依赖链。
 * 拆开后 echarts 只在 EChart.vue 挂载时动态 import，实现真正按需加载。
 */
export type { EChartsCoreOption } from 'echarts/core'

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
