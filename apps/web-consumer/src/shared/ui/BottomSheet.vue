<script setup lang="ts">
import AppIcon from './AppIcon.vue'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{ open: boolean; title?: string; ariaLabel?: string }>()
const emit = defineEmits<{ close: [] }>()

let previousOverflow: string | null = null
const dragY = ref(0)
const dragging = ref(false)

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
    if (open) {
      dragY.value = 0
      lockBody()
    } else {
      unlockBody()
    }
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

// ---- 顶部把手下滑关闭（移动端原生手感） ----
let dragStartY = 0
let dragStartAt = 0
let lastY = 0
let lastMoveAt = 0
let lastVelocity = 0
let activePointerId: number | null = null

function onDragStart(event: PointerEvent): void {
  if (!props.open || event.button !== 0) return
  activePointerId = event.pointerId
  dragStartY = event.clientY
  lastY = event.clientY
  dragStartAt = performance.now()
  lastMoveAt = dragStartAt
  lastVelocity = 0
  dragY.value = 0
  dragging.value = true
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onDragMove(event: PointerEvent): void {
  if (!dragging.value || event.pointerId !== activePointerId) return
  const now = performance.now()
  const y = event.clientY
  const dy = Math.max(0, y - dragStartY)
  dragY.value = dy
  const dt = now - lastMoveAt
  if (dt > 0) lastVelocity = (y - lastY) / dt
  lastY = y
  lastMoveAt = now
  if (dy > 0) event.preventDefault()
}

function onDragEnd(event: PointerEvent): void {
  if (!dragging.value || event.pointerId !== activePointerId) return
  dragging.value = false
  activePointerId = null
  const elapsed = performance.now() - dragStartAt
  const fast = elapsed < 400 && lastVelocity > 0.45
  const far = dragY.value >= 84
  if (fast || far) {
    dragY.value = 0
    close()
  } else {
    // 未达阈值回弹
    dragY.value = 0
  }
}

function onDragCancel(): void {
  dragging.value = false
  activePointerId = null
  dragY.value = 0
}
</script>

<template>
  <Teleport to="body">
    <Transition name="sheet">
      <div v-if="open" class="sheet-root fixed inset-0 z-50 flex justify-center bg-[#1a140f]/50" @click.self="close">
        <div
          class="sheet-panel absolute bottom-0 w-full max-w-[480px] rounded-t-[24px] border-t border-[var(--c-border)] bg-[var(--c-surface)] shadow-[0_-20px_50px_-24px_rgba(30,20,10,.4)] safe-bottom"
          :class="{ 'is-dragging': dragging }"
          :style="dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined"
          role="dialog"
          aria-modal="true"
          :aria-label="ariaLabel || title || '弹窗内容'"
        >
          <!-- 拖动把手：可下滑关闭，也可点击关闭 -->
          <div
            class="sheet-grab flex shrink-0 cursor-grab touch-none items-center justify-center pb-1 pt-3 active:cursor-grabbing"
            role="button"
            tabindex="0"
            aria-label="下滑关闭弹窗"
            @pointerdown="onDragStart"
            @pointermove="onDragMove"
            @pointerup="onDragEnd"
            @pointercancel="onDragCancel"
            @keydown.enter.prevent="close"
            @keydown.space.prevent="close"
          >
            <div class="h-[3px] w-10 rounded-full bg-[var(--c-accent)]/35" />
          </div>
          <div class="flex min-h-11 items-center justify-between gap-3 px-5 pb-1 pt-1">
            <h3 v-if="title" class="type-serif min-w-0 truncate text-[18px] font-semibold">{{ title }}</h3>
            <span v-else />
            <button
              class="press flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] bg-transparent text-[var(--c-muted)]"
              aria-label="关闭"
              @click="close"
            >
              <AppIcon name="close" :size="18" />
            </button>
          </div>
          <div class="sheet-body max-h-[82dvh] overflow-y-auto overscroll-contain">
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
.sheet-panel {
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}
.sheet-panel.is-dragging {
  transition: none;
}
.sheet-enter-from .sheet-panel,
.sheet-leave-to .sheet-panel {
  transform: translateY(100%);
}
.sheet-leave-active .sheet-panel {
  transition: transform 0.22s cubic-bezier(0.4, 0, 1, 1);
}
.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}

/* 平板横屏 / 宽屏：底部弹层收敛为居中对话框，内容区内部滚动，不横向拉满 */
@media (min-width: 640px) and (min-height: 500px) {
  .sheet-root {
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .sheet-panel {
    position: relative;
    bottom: auto;
    width: 100%;
    max-width: 560px;
    max-height: calc(100dvh - 48px);
    display: flex;
    flex-direction: column;
    border: 1px solid var(--c-border);
    border-radius: var(--radius-sheet);
    box-shadow: 0 28px 70px -28px rgba(24, 16, 10, 0.5);
  }
  .sheet-panel.safe-bottom {
    padding-bottom: env(safe-area-inset-bottom);
  }
  .sheet-grab {
    display: none;
  }
  .sheet-body {
    flex: 1 1 auto;
    min-height: 0;
    max-height: none;
    overflow-y: auto;
  }
  .sheet-enter-from .sheet-panel,
  .sheet-leave-to .sheet-panel {
    transform: translateY(14px) scale(0.985);
  }
}
</style>
