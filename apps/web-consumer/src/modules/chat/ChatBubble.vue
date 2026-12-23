<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  guestChatDeliveryHint,
  guestChatPreview,
  type GuestChatBubble,
} from '@restaurant/consumer-core'
import { useGuestChatStore } from '@/stores/guest-chat'
import AppIcon from '@/shared/ui/AppIcon.vue'

const props = defineProps<{
  bubble: GuestChatBubble
  sessionId: string
  /** 会话门店名：员工消息缺少 senderStoreName 快照（旧消息）时的兜底 */
  storeName?: string
  closed?: boolean
}>()

const emit = defineEmits<{
  retry: [clientMsgId: string]
  preview: [src: string]
}>()

const chatStore = useGuestChatStore()

const isMine = computed(() => props.bubble.senderType === 'GUEST')
const isSystem = computed(() => props.bubble.senderType === 'SYSTEM')
const mediaId = computed(() => props.bubble.media?.id ?? null)

const senderName = computed(() => {
  if (props.bubble.senderType === 'STAFF') return props.bubble.senderName || '门店'
  if (props.bubble.senderType === 'GUEST') return props.bubble.senderName || '我'
  return ''
})
const avatarChar = computed(() => senderName.value.trim().slice(0, 1) || '店')
/** 员工气泡身份角标统一展示所属门店名，不向顾客暴露内部职务（副厨师长/员工等） */
const storeLabel = computed(() => {
  if (props.bubble.senderType !== 'STAFF') return ''
  return (props.bubble.senderStoreName ?? '').trim() || (props.storeName ?? '').trim()
})

/** 图片气泡可展示的 src：优先乐观项本地预览，否则向控制器要（带令牌 blob/objectURL 缓存） */
const imageSrc = ref<string | null>(props.bubble.localPreview ?? null)
const imageFailed = ref(false)
const quoteThumb = ref<string | null>(null)

async function loadSrc(id: string, fallbackPreview?: string | null): Promise<string | null> {
  if (fallbackPreview) return fallbackPreview
  const controller = chatStore.getController(props.sessionId)
  if (!controller) return null
  const peeked = controller.peekMedia(id)
  if (peeked) return peeked
  try {
    return await controller.resolveMedia(id)
  } catch {
    return null
  }
}

watch(
  [mediaId, () => props.bubble.localPreview],
  async ([id, preview]) => {
    imageFailed.value = false
    if (preview) {
      imageSrc.value = preview
      return
    }
    if (!id) {
      imageSrc.value = null
      return
    }
    const src = await loadSrc(id)
    if (src) imageSrc.value = src
    else imageFailed.value = true
  },
  { immediate: true },
)

const replyQuote = computed(() => {
  const reply = props.bubble.replyTo
  if (!reply) return null
  return {
    text: reply.kind === 'IMAGE' ? '[图片]' : guestChatPreview({ kind: 'TEXT', content: reply.content ?? '' }),
    mediaId: reply.kind === 'IMAGE' ? (reply.mediaId ?? null) : null,
  }
})

watch(
  () => replyQuote.value?.mediaId ?? null,
  async (id) => {
    if (!id) {
      quoteThumb.value = null
      return
    }
    quoteThumb.value = await loadSrc(id)
  },
  { immediate: true },
)

const canPreview = computed(() => props.bubble.kind === 'IMAGE' && !!imageSrc.value)

/** 投递状态提示（弱网待发送/发送中/失败原因/不可重试）统一由 consumer-core 给出，两端一致 */
const deliveryHint = computed(() =>
  isMine.value ? guestChatDeliveryHint(props.bubble, { closed: props.closed }) : null,
)

function openPreview(): void {
  if (imageSrc.value) emit('preview', imageSrc.value)
}

function retry(): void {
  if (props.bubble.clientMsgId) emit('retry', props.bubble.clientMsgId)
}
</script>

<template>
  <!-- 系统提示（如服务员接起 / 本桌已结账）居中弱化显示 -->
  <div v-if="isSystem" class="my-2 flex justify-center">
    <span class="max-w-[86%] rounded-full bg-[var(--c-surface-2)] px-3 py-1 text-center text-[11.5px] leading-snug text-[var(--c-muted)]">
      {{ bubble.content }}
    </span>
  </div>

  <div v-else class="flex w-full gap-2" :class="isMine ? 'flex-row-reverse' : 'flex-row'">
    <!-- 头像：员工取姓名首字（无真人头像，靠姓名 + 角色区分是谁在回） -->
    <span
      v-if="!isMine"
      class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[13px] font-semibold text-[var(--c-on-primary)]"
      aria-hidden="true"
    >
      {{ avatarChar }}
    </span>

    <div class="flex min-w-0 max-w-[78%] flex-col" :class="isMine ? 'items-end' : 'items-start'">
      <!-- 员工气泡上方：姓名 + 所属门店名（不展示职务） -->
      <div v-if="!isMine" class="mb-1 flex items-center gap-1.5 px-1">
        <span class="text-[12px] font-medium leading-none text-[var(--c-muted)]">{{ senderName }}</span>
        <span
          v-if="storeLabel"
          class="rounded bg-[var(--c-primary)]/10 px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-[var(--c-primary)]"
        >
          {{ storeLabel }}
        </span>
      </div>

      <div
        class="flex flex-col gap-1.5"
        :class="isMine ? 'items-end' : 'items-start'"
      >
        <!-- 回复引用块（对应桌台聊天的「引用某条消息回复」） -->
        <div
          v-if="replyQuote"
          class="max-w-full rounded-xl bg-black/[0.05] px-2.5 py-1.5 text-[12px] leading-snug text-[var(--c-muted)]"
        >
          <div class="flex items-center gap-1.5">
            <img
              v-if="quoteThumb"
              :src="quoteThumb"
              alt="被引用的图片"
              class="h-7 w-7 rounded object-cover"
            />
            <span class="line-clamp-2 break-words">{{ replyQuote.text }}</span>
          </div>
        </div>

        <!-- 图片消息 -->
        <template v-if="bubble.kind === 'IMAGE'">
          <button
            v-if="imageSrc"
            type="button"
            class="press block overflow-hidden rounded-2xl border border-[var(--c-border)] bg-[var(--c-surface-2)]"
            :class="isMine ? 'rounded-tr-md' : 'rounded-tl-md'"
            aria-label="查看大图"
            :disabled="!canPreview"
            @click="openPreview"
          >
            <img
              :src="imageSrc"
              alt="聊天图片"
              class="block max-h-[260px] max-w-[220px] object-cover"
            />
          </button>
          <div
            v-else
            class="flex h-[120px] w-[140px] items-center justify-center rounded-2xl border border-dashed border-[var(--c-border)] bg-[var(--c-surface-2)] text-[12px] text-[var(--c-muted)]"
          >
            {{
              imageFailed
                ? '图片加载失败'
                : bubble.uploading
                  ? '上传中…'
                  : bubble.delivery === 'QUEUED'
                    ? '等待网络上传'
                    : bubble.delivery === 'FAILED'
                      ? '图片未发送'
                      : '图片加载中…'
            }}
          </div>
        </template>

        <!-- 文本消息 -->
        <div
          v-else
          class="whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-relaxed"
          :class="
            isMine
              ? 'rounded-tr-md bg-[var(--c-primary)] text-[var(--c-on-primary)]'
              : 'rounded-tl-md border border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-fg)]'
          "
        >{{ bubble.content }}</div>
      </div>

      <!-- 本人气泡的投递状态：等待网络 / 发送中 / 失败原因（可重试才可点） -->
      <div
        v-if="isMine && deliveryHint"
        class="mt-1 flex items-center gap-1 px-1 text-[11px]"
      >
        <button
          v-if="deliveryHint.canRetry"
          type="button"
          class="press flex items-center gap-1"
          :class="deliveryHint.tone === 'danger' ? 'text-[var(--c-accent)]' : 'text-[var(--c-muted)]'"
          @click="retry"
        >
          <AppIcon v-if="deliveryHint.tone === 'danger'" name="warning" :size="12" />
          {{ deliveryHint.text }}
        </button>
        <span
          v-else
          class="flex items-center gap-1"
          :class="deliveryHint.tone === 'danger' ? 'text-[var(--c-accent)]' : 'text-[var(--c-muted)]'"
        >
          <AppIcon v-if="deliveryHint.tone === 'danger'" name="warning" :size="12" />
          {{ deliveryHint.text }}
        </span>
      </div>
    </div>
  </div>
</template>