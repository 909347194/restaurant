<script setup lang="ts">
/**
 * 写操作「来源端」徽标：多端可写、但每次写必须可排查——列表/时间线/流水旁标出这次写入来自哪一端。
 * 来源由服务端按令牌/上下文推导（见 @restaurant/shared WRITE_SOURCE），这里只做展示。
 */
import { WRITE_SOURCE_LABELS, type WriteSource } from "@restaurant/shared";

defineProps<{ source: WriteSource | null | undefined }>();

function cls(source: WriteSource | null | undefined): string {
  switch (source) {
    case "desktop-workbench":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700";
    case "mobile-app":
      return "border-sky-500/40 bg-sky-500/10 text-sky-700";
    case "web":
      return "border-indigo-500/40 bg-indigo-500/10 text-indigo-700";
    case "system":
      return "border bg-muted text-muted-foreground";
    default:
      return "border border-dashed text-muted-foreground";
  }
}

function label(source: WriteSource | null | undefined): string {
  return source ? (WRITE_SOURCE_LABELS[source] ?? source) : "—";
}
</script>

<template>
  <span
    class="inline-block whitespace-nowrap rounded border px-1.5 py-0.5 text-xs"
    :class="cls(source)"
  >
    {{ label(source) }}
  </span>
</template>
