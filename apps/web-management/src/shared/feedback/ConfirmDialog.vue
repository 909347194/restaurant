<script setup lang="ts">
/**
 * 通用确认对话框（基于 reka-ui AlertDialog，无障碍/键盘/焦点管理开箱即用）。
 * 替代散落的 window.confirm，危险操作（注销）传 danger 高亮确认按钮。
 * 用法：v-model:open 控制显示，点确认 emit('confirm')，由调用方执行动作。
 *
 * 注意：确认按钮故意用原生 button 而不是 AlertDialogAction —— 后者点击后会立即
 * 关闭弹窗并触发 update:open(false)，调用方基于弹窗状态缓存的待确认对象会被先清空，
 * 导致「确认」动作实际未执行（回滚配置、撤回公告等）；同时也让 loading 状态得以展示。
 * 调用方在动作成功后自行关闭（失败时保留弹窗便于重试）。
 */
import { AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogPortal, AlertDialogRoot, AlertDialogTitle } from 'reka-ui'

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
        <div class="mt-6 flex justify-end gap-2">
          <AlertDialogCancel
            class="h-9 rounded-md border px-4 text-sm disabled:opacity-50"
            :disabled="props.loading"
          >{{ props.cancelText }}</AlertDialogCancel>
          <button
            type="button"
            class="h-9 rounded-md px-4 text-sm text-primary-foreground disabled:opacity-50"
            :class="props.danger ? 'bg-destructive' : 'bg-primary'"
            :disabled="props.loading"
            @click="emit('confirm')"
          >{{ props.confirmText }}</button>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
