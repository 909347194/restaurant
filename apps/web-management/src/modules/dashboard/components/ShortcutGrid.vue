<script setup lang="ts">
/**
 * 工作台通用快捷入口网格：传入已按角色过滤好的条目，组件不做权限判断。
 * 权限判定在各工作台/分发器完成，保持「谁能看到什么」集中在一处。
 */
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export interface Shortcut {
  name: string
  title: string
  desc: string
}

defineProps<{ items: Shortcut[] }>()
</script>

<template>
  <div v-if="items.length" class="grid gap-3 md:grid-cols-3">
    <Card
      v-for="s in items"
      :key="s.name"
      class="cursor-pointer transition-colors hover:border-primary"
      @click="$router.push({ name: s.name })"
    >
      <CardHeader class="pb-1"><CardTitle class="text-sm">{{ s.title }}</CardTitle></CardHeader>
      <CardContent><p class="text-xs text-muted-foreground">{{ s.desc }}</p></CardContent>
    </Card>
  </div>
</template>
