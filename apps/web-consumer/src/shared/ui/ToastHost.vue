<script setup lang="ts">
import { toasts } from './toast'
</script>

<template>
  <div class="pointer-events-none fixed left-0 right-0 top-0 z-[70] flex justify-center px-4 safe-top" role="status" aria-live="polite">
    <div class="mt-3 flex w-full max-w-[440px] flex-col items-center gap-2">
      <TransitionGroup name="toast">
        <div
          v-for="item in toasts"
          :key="item.id"
          class="rounded-full px-4 py-2 text-[13px] font-medium shadow-lg backdrop-blur"
          :class="{
            'bg-[var(--c-primary)] text-[var(--c-on-primary)]': item.tone === 'success',
            'bg-red-600 text-white': item.tone === 'error',
            'bg-black/80 text-white': item.tone === 'default',
          }"
        >
          {{ item.message }}
        </div>
      </TransitionGroup>
    </div>
  </div>
</template>

<style scoped>
.toast-enter-active,
.toast-leave-active {
  transition: all 0.22s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-8px) scale(0.96);
}
</style>
