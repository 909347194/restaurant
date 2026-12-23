<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { GUEST_CHAT_CONTENT_MAX } from '@restaurant/shared/constants'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { compressGuestChatImage, validateGuestChatImage } from './media'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    placeholder?: string
    disabled?: boolean
    maxLength?: number
  }>(),
  {
    modelValue: '',
    placeholder: '输入消息，服务员看到会回复',
    disabled: false,
    maxLength: GUEST_CHAT_CONTENT_MAX,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  send: [text: string]
  sendImage: [payload: { file: Blob; previewUrl: string }]
}>()

/** 受控输入：草稿由父组件（聊天页 + 控制器本机存储）持有，刷新/离开不丢 */
const text = computed({
  get: () => props.modelValue,
  set: (value: string) => emit('update:modelValue', value),
})
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const processingImage = ref(false)

const trimmed = computed(() => text.value.trim())
const canSend = computed(() => !props.disabled && trimmed.value.length > 0)
const counterVisible = computed(() => text.value.length > 0)
const nearLimit = computed(() => text.value.length >= props.maxLength - 20)

function autoGrow(): void {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 96)}px`
}

function submit(): void {
  if (!canSend.value) return
  const value = trimmed.value
  emit('send', value)
  emit('update:modelValue', '')
  void nextTick(autoGrow)
}

function pickImage(): void {
  if (props.disabled || processingImage.value) return
  fileInputRef.value?.click()
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  // 立即清空，保证同一张图删掉再选也能再次触发 change
  input.value = ''
  if (!file) return
  const invalid = validateGuestChatImage(file)
  if (invalid) {
    toast(invalid, 'error')
    return
  }
  processingImage.value = true
  try {
    const blob = await compressGuestChatImage(file)
    const previewUrl = URL.createObjectURL(blob)
    emit('sendImage', { file: blob, previewUrl })
  } catch {
    toast('图片处理失败，请换一张再试', 'error')
  } finally {
    processingImage.value = false
  }
}

function setText(value: string): void {
  emit('update:modelValue', value)
  void nextTick(() => {
    autoGrow()
    textareaRef.value?.focus()
  })
}

function focus(): void {
  textareaRef.value?.focus()
}

defineExpose({ setText, focus })
</script>

<template>
  <div class="chat-composer">
    <div class="flex items-end gap-2">
      <button
        type="button"
        class="press hit-area icon-btn h-10 w-10 shrink-0 disabled:opacity-50"
        aria-label="发送图片"
        :disabled="disabled || processingImage"
        @click="pickImage"
      >
        <AppIcon name="image" :size="18" />
      </button>
      <div
        class="min-w-0 flex-1 rounded-[18px] border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-2 transition-colors focus-within:border-[var(--c-primary)]/50"
      >
        <textarea
          ref="textareaRef"
          v-model="text"
          rows="1"
          :maxlength="maxLength"
          :disabled="disabled"
          :placeholder="placeholder"
          class="block max-h-[96px] w-full resize-none bg-transparent text-[14px] leading-relaxed text-[var(--c-fg)] outline-none placeholder:text-[var(--c-muted)] disabled:opacity-60"
          @input="autoGrow"
        />
        <div class="mt-1 flex items-center justify-between gap-2">
          <span
            class="text-[11px] leading-none"
            :class="nearLimit ? 'text-[var(--c-accent)]' : 'text-[var(--c-muted)]'"
          >
            <template v-if="counterVisible">{{ text.length }}/{{ maxLength }}</template>
          </span>
          <!-- 不能用 btn-primary：它带 width:100% / min-height:50px，会撑满整行 -->
          <button
            type="button"
            class="press chat-send-btn"
            :disabled="!canSend"
            @click="submit"
          >
            发送
          </button>
        </div>
      </div>
    </div>
    <!-- H5 选图：不加 capture，相册与拍照都由系统菜单给 -->
    <input
      ref="fileInputRef"
      type="file"
      accept="image/jpeg,image/png,image/webp"
      class="hidden"
      @change="onFileChange"
    />
  </div>
</template>