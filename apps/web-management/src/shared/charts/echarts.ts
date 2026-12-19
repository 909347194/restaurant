/**
 * ECharts 模块化注册：只引入项目用到的折线/柱状/饼图与配套组件，控制包体积。
 * 主题色从 CSS 变量（--chart-1..5）读取，纯工具函数放在 chart-utils.ts（无运行时依赖）。
 *
 * 本模块由 EChart.vue 在组件挂载时动态 import，不进入任何静态 chunk；
 * 只有真正渲染图表的页面才会下载 echarts。
 */
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import {
  GraphicComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
])

export { echarts }
