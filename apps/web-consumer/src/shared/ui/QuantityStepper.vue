<script setup lang="ts">
import AppIcon from './AppIcon.vue'
withDefaults(
  defineProps<{ modelValue: number; min?: number; max?: number; disabled?: boolean }>(),
  { min: 1, max: 99, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()
</script>

<template>
  <div class="inline-flex items-center gap-1 rounded-full bg-[var(--c-surface-2)] p-1">
    <button
      class="press hit-area flex h-8 w-8 items-center justify-center rounded-full bg-[var(--c-surface)] disabled:opacity-35"
      :disabled="disabled || modelValue <= min"
      aria-label="减少数量"
      @click="emit('update:modelValue', Math.max(min, modelValue - 1))"
    >
      <AppIcon name="minus" :size="15" />
    </button>
    <span class="min-w-6 text-center text-[15px] font-semibold tabular-nums">{{ modelValue }}</span>
    <button
      class="press hit-area flex h-8 w-8 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] disabled:opacity-35"
      :disabled="disabled || modelValue >= max"
      aria-label="增加数量"
      @click="emit('update:modelValue', Math.min(max, modelValue + 1))"
    >
      <AppIcon name="plus" :size="15" />
    </button>
  </div>
</template>

