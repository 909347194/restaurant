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
          class="rounded-xl border px-4 py-2.5 text-[13px] font-medium tracking-wide shadow-[0_14px_30px_-16px_rgba(25,18,12,.55)] backdrop-blur"
          :class="{
            'border-white/10 bg-[var(--c-primary)] text-[var(--c-on-primary)]': item.tone === 'success',
            'border-[#e6bcb2] bg-[#7c2b20] text-[#fbf1e7]': item.tone === 'error',
            'border-white/10 bg-[#241d17]/92 text-[#fbf6ec]': item.tone === 'default',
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
