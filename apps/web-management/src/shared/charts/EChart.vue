<script setup lang="ts">
/**
 * 通用 ECharts 容器：折线/柱状/饼图共用。
 * echarts 在组件挂载时才动态 import，不进主 chunk；卸载时释放实例与监听器。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ECharts, EChartsCoreOption } from 'echarts/core'

const props = withDefaults(
  defineProps<{
    option: EChartsCoreOption
    height?: number
  }>(),
  { height: 280 },
)

const el = ref<HTMLDivElement | null>(null)
let chart: ECharts | null = null
let observer: ResizeObserver | null = null
let disposed = false

/** 动态加载 echarts 并初始化；加载期间组件可能已卸载，故成功后二次确认。 */
async function ensureChart(): Promise<void> {
  if (chart || disposed || !el.value) return
  const { echarts } = await import('./echarts')
  if (disposed || !el.value) return
  chart = echarts.init(el.value)
  chart.setOption(props.option, true)
  observer = new ResizeObserver(() => chart?.resize())
  observer.observe(el.value)
}

watch(
  () => props.option,
  (option) => chart?.setOption(option, true),
  { deep: true },
)

onMounted(ensureChart)

onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  chart?.dispose()
  chart = null
  observer = null
})
</script>

<template>
  <div ref="el" :style="{ width: '100%', height: `${height}px` }" />
</template>
