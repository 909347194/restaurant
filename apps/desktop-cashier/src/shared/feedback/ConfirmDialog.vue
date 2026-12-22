<script setup lang="ts">
/**
 * 通用确认对话框（基于 reka-ui AlertDialog，无障碍/键盘/焦点管理开箱即用）。
 * 替代散落的 window.confirm，危险操作（注销）传 danger 高亮确认按钮。
 * 用法：v-model:open 控制显示，点确认 emit('confirm')，由调用方执行动作。
 */
import { AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogPortal, AlertDialogRoot, AlertDialogTitle } from "reka-ui"

const props = withDefaults(
  defineProps<{
    open: boolean
    title?: string
    description?: string
    confirmText?: string
    cancelText?: string
    danger?: boolean
    loading?: boolean
  }>(),
  {
    title: '请确认',
    description: '',
    confirmText: '确认',
    cancelText: '取消',
    danger: false,
    loading: false,
  },
)

const emit = defineEmits<{ 'update:open': [value: boolean]; confirm: [] }>()

function onOpenChange(value: boolean) {
  emit('update:open', value)
}
</script>

<template>
  <AlertDialogRoot :open="props.open" @update:open="onOpenChange">
    <AlertDialogPortal>
      <AlertDialogContent
        class="fixed left-1/2 top-1/2 z-50 w-[min(92vw,400px)] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-card p-6 shadow-lg focus:outline-none"
      >
        <div>
          <AlertDialogTitle class="text-base font-semibold">{{ props.title }}</AlertDialogTitle>
          <AlertDialogDescription v-if="props.description" class="mt-2 text-sm text-muted-foreground">
            {{ props.description }}
          </AlertDialogDescription>
        </div>
        <!-- 额外内容区：如取消订单的原因输入框；校验与提交由调用方在 confirm 回调里处理 -->
        <slot />
        <div class="mt-6 flex justify-end gap-2">
          <AlertDialogCancel
            class="h-10 rounded-lg border px-4 text-sm disabled:opacity-50"
            :disabled="props.loading"
          >{{ props.cancelText }}</AlertDialogCancel>
          <AlertDialogAction
            class="h-10 rounded-lg px-4 text-sm text-primary-foreground disabled:opacity-50"
            :class="props.danger ? 'bg-destructive' : 'bg-primary'"
            :disabled="props.loading"
            @click="emit('confirm')"
          >{{ props.confirmText }}</AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
