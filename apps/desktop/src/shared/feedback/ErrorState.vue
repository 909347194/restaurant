<script setup lang="ts">
/**
 * 通用加载失败态：统一错误文案、提示与重试交互。
 * - 默认简洁居中（整页占位）；card 模式用于卡片式布局；
 * - 外层 class 由调用方继承（如商品区传 py-16），无需额外的布局参数。
 */
withDefaults(
  defineProps<{
    message: string;
    hint?: string;
    retryText?: string;
    card?: boolean;
  }>(),
  {
    hint: "",
    retryText: "重试",
    card: false,
  },
);

const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <div
    class="flex flex-1 flex-col items-center justify-center gap-2"
    :class="card ? 'rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center' : ''"
  >
    <p class="text-sm text-destructive">{{ message }}</p>
    <p v-if="hint" class="text-xs text-muted-foreground">{{ hint }}</p>
    <button class="mt-3 rounded-md border bg-card px-4 py-1.5 text-sm hover:bg-muted" @click="emit('retry')">
      {{ retryText }}
    </button>
  </div>
</template>
