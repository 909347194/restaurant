<script setup lang="ts">
import AppIcon from './AppIcon.vue'
withDefaults(
  defineProps<{ modelValue: number; min?: number; max?: number; disabled?: boolean }>(),
  { min: 1, max: 99, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()
</script>

<template>
  <div class="inline-flex items-center gap-1.5">
    <button
      class="press hit-area stepper-btn disabled:opacity-35"
      :disabled="disabled || modelValue <= min"
      aria-label="减少数量"
      @click="emit('update:modelValue', Math.max(min, modelValue - 1))"
    >
      <AppIcon name="minus" :size="14" />
    </button>
    <span class="type-serif min-w-[22px] text-center text-[15px] font-semibold">{{ modelValue }}</span>
    <button
      class="press hit-area stepper-btn"
      data-primary="true"
      :disabled="disabled || modelValue >= max"
      aria-label="增加数量"
      @click="emit('update:modelValue', Math.min(max, modelValue + 1))"
    >
      <AppIcon name="plus" :size="14" />
    </button>
  </div>
</template>