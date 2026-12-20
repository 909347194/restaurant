<script setup lang="ts">
import AppIcon from './AppIcon.vue'
import { onBeforeUnmount, onMounted, watch } from 'vue'

const props = defineProps<{ open: boolean; title?: string; ariaLabel?: string }>()
const emit = defineEmits<{ close: [] }>()

let previousOverflow: string | null = null

function lockBody(): void {
  if (previousOverflow !== null) return
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
}

function unlockBody(): void {
  if (previousOverflow === null) return
  document.body.style.overflow = previousOverflow
  previousOverflow = null
}

function onKeydown(event: KeyboardEvent): void {
  if (props.open && event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) lockBody()
    else unlockBody()
  },
  { immediate: true },
)

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  unlockBody()
})

function close(): void {
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="sheet">
      <div v-if="open" class="fixed inset-0 z-50 flex justify-center bg-black/45" @click.self="close">
        <div
          class="absolute bottom-0 w-full max-w-[480px] rounded-t-[28px] bg-[var(--c-surface)] shadow-2xl safe-bottom"
          role="dialog"
          aria-modal="true"
          :aria-label="ariaLabel || title || '弹窗内容'"
        >
          <div class="mx-auto mt-2.5 h-1 w-10 rounded-full bg-black/15" />
          <div v-if="title" class="flex items-center justify-between px-5 pt-3">
            <h3 class="text-[17px] font-semibold">{{ title }}</h3>
            <button class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface-2)]" aria-label="关闭" @click="close">
              <AppIcon name="close" :size="18" />
            </button>
          </div>
          <div class="max-h-[82dvh] overflow-y-auto overscroll-contain">
            <slot />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>


<style scoped>
.sheet-enter-active,
.sheet-leave-active {
  transition: opacity 0.2s ease;
}
.sheet-enter-active > div,
.sheet-leave-active > div {
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}
.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}
.sheet-enter-from > div,
.sheet-leave-to > div {
  transform: translateY(100%);
}
</style>
