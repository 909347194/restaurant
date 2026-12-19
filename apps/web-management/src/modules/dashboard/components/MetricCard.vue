<script setup lang="ts">
/** 工作台通用指标卡：点击可下钻到目标页（不传 to 则不可点）。 */
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

withDefaults(
  defineProps<{
    label: string
    value: string | number
    hint?: string
    to?: string
  }>(),
  { hint: '' },
)
</script>

<template>
  <Card
    :class="to ? 'cursor-pointer transition-colors hover:border-primary' : ''"
    @click="to && $router.push({ name: to })"
  >
    <CardHeader class="pb-1">
      <CardTitle class="text-xs font-normal text-muted-foreground">{{ label }}</CardTitle>
    </CardHeader>
    <CardContent>
      <p class="text-2xl font-semibold">{{ value }}</p>
      <p v-if="hint" class="mt-0.5 text-[11px] text-muted-foreground">{{ hint }}</p>
    </CardContent>
  </Card>
</template>
