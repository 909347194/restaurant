<script setup lang="ts">
/**
 * 成本分析：占位框架。按拍板「成本区全显示待接入」——所有数字位标注待接入，不显示 0 或假数据。
 * 依赖：食材成本需采购/库存/BOM 模块；此处先固化口径与页面结构，后续接入。
 */
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

interface CostBlock {
  title: string
  note: string
  source: string
}
const blocks: CostBlock[] = [
  { title: '食材 / 物料成本', note: '按门店、品类统计耗用与成本率', source: '待采购 / 库存 / BOM 模块接入' },
  { title: '人员成本', note: '按门店汇总在职月薪', source: '待口径确认后接入（薪资核算页已有明细）' },
  { title: '毛利 / 成本率', note: '营收 − 食材成本 − 人员成本', source: '待上述成本项齐备后计算' },
  { title: '成本趋势', note: '日 / 月 / 年成本走势', source: '待成本数据接入' },
]
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">成本分析</h2>
      <p class="text-xs text-muted-foreground">
        成本数据依赖采购、库存与 BOM 模块，尚未接入。本页先固化指标口径与页面结构，所有数字位标注「待接入」，不显示占位数字。
      </p>
    </div>

    <div class="grid gap-3 md:grid-cols-2">
      <Card v-for="b in blocks" :key="b.title">
        <CardHeader class="pb-2">
          <div class="flex items-center justify-between">
            <CardTitle class="text-sm">{{ b.title }}</CardTitle>
            <Badge variant="secondary">待接入</Badge>
          </div>
          <CardDescription class="text-xs">{{ b.note }}</CardDescription>
        </CardHeader>
        <CardContent>
          <div class="flex h-24 items-center justify-center rounded-md border border-dashed bg-muted/30 text-sm text-muted-foreground">
            {{ b.source }}
          </div>
        </CardContent>
      </Card>
    </div>

    <Card>
      <CardHeader class="pb-2"><CardTitle class="text-sm">口径说明（已固化，接数据时直接套用）</CardTitle></CardHeader>
      <CardContent class="space-y-2 text-xs text-muted-foreground">
        <p>· 销售额：已收款订单（已收款 / 制作中 / 已完成）的订单金额合计，取消单与未收款单不计。</p>
        <p>· 食材成本：订单行按菜品配方（BOM）展开的原料耗用 × 采购价，需库存模块提供出入库与盘点数据。</p>
        <p>· 人员成本：在职员工月薪按门店汇总，需与财务确认是否含社保、公积金及分摊口径。</p>
        <p>· 毛利 = 销售额 − 食材成本 − 人员成本；成本率 = 成本 ÷ 销售额。时间按北京自然日切分。</p>
      </CardContent>
    </Card>
  </section>
</template>
