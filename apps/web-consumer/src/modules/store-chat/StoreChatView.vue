<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import {
  appendQuickChatDraft,
  clearStoreInquiryCredential,
  connectConsumerRealtime,
  createGuestChatController,
  ensureStoreInquiryCredential,
  type GuestChatBubble,
  type GuestChatController,
  type GuestChatSendOutcome,
  type GuestChatSnapshot,
  type RealtimeConnection,
} from '@restaurant/consumer-core'
import { GUEST_CHAT_CONTENT_MAX, STORE_INQUIRY_QUICK_PHRASES } from '@restaurant/shared/constants'
import { consumerApi as api } from '@/shared/api'
import { storageAdapter } from '@/shared/adapters/storage'
import { socketAdapter } from '@/shared/adapters/socket'
import { applyTheme } from '@/shared/theme'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import ChatBubble from '@/modules/chat/ChatBubble.vue'
import ChatComposer from '@/modules/chat/ChatComposer.vue'
import { useGuestChatStore } from '@/stores/guest-chat'

/**
 * 门店咨询聊天（H5，未扫码也能联系门店）：
 * - 独立咨询令牌 + 线程，和桌台“联系服务员”完全隔离；
 * - 复用 consumer-core 聊天控制器（弱网 outbox / 草稿 / 分页 / 图片缓存）与现有气泡/输入组件；
 * - 每个 storeId 独立本地凭证，多门店互不串线程。
 */
const route = useRoute()
const router = useRouter()
const chatStore = useGuestChatStore()
const storeId = computed(() => String(route.params.storeId ?? ''))

const storeQuery = useQuery({
  queryKey: computed(() => ['consumer-store', storeId.value]),
  queryFn: () => api.getStore(storeId.value),
  enabled: computed(() => !!storeId.value),
  retry: false,
  staleTime: 60_000,
})

const threadId = ref<string | null>(null)
const controller = ref<GuestChatController | null>(null)
const initError = ref('')
const initializing = ref(true)
let connection: RealtimeConnection | null = null
let disposed = false

const EMPTY_SNAPSHOT: GuestChatSnapshot = {
  phase: 'loading',
  enabled: null,
  state: null,
  bubbles: [],
  hasMore: false,
  loadingOlder: false,
  closed: false,
  error: null,
  lastSeenAt: null,
  unreadCount: 0,
  online: true,
  queuedCount: 0,
}
const snapshot = computed<GuestChatSnapshot>(() =>
  threadId.value ? chatStore.snapshot(threadId.value) : EMPTY_SNAPSHOT,
)
const chatState = computed(() => snapshot.value.state)
const storeName = computed(
  () => chatState.value?.storeName || storeQuery.data.value?.name || '联系门店',
)
const subtitle = computed(() => '订座 · 包间 · 菜单咨询')

const listRef = ref<HTMLElement | null>(null)
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null)
const previewSrc = ref<string | null>(null)
const draft = ref('')
let draftBoundThread: string | null = null

const loadingInitial = computed(
  () => initializing.value || (snapshot.value.phase === 'loading' && snapshot.value.bubbles.length === 0),
)
const loadFailed = computed(() => !initializing.value && (!!initError.value || snapshot.value.phase === 'error'))
const composerVisible = computed(
  () =>
    !initializing.value &&
    !initError.value &&
    snapshot.value.enabled !== false &&
    !snapshot.value.closed &&
    (snapshot.value.phase === 'ready' || snapshot.value.bubbles.length > 0),
)

type ChatRow =
  | { type: 'time'; key: string; label: string }
  | { type: 'msg'; key: string; bubble: GuestChatBubble }
const TIME_GAP_MS = 5 * 60_000

function formatTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return hm
  const sameYear = d.getFullYear() === now.getFullYear()
  return sameYear
    ? `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

const rows = computed<ChatRow[]>(() => {
  const out: ChatRow[] = []
  let prevAt: number | null = null
  for (const bubble of snapshot.value.bubbles) {
    const at = new Date(bubble.createdAt).getTime()
    const needTime =
      prevAt === null || !Number.isFinite(at) || Math.abs(at - prevAt) > TIME_GAP_MS
    if (needTime) {
      out.push({ type: 'time', key: `time:${bubble.id}`, label: formatTime(bubble.createdAt) })
    }
    out.push({ type: 'msg', key: bubble.id, bubble })
    if (Number.isFinite(at)) prevAt = at
  }
  return out
})

async function scrollToBottom(): Promise<void> {
  await nextTick()
  const el = listRef.value
  if (el) el.scrollTop = el.scrollHeight
}

function markSeen(): void {
  if (document.visibilityState === 'hidden') return
  controller.value?.markSeen()
}

function startRealtime(token: string, thread: string): void {
  connection?.disconnect()
  connection = connectConsumerRealtime(socketAdapter, token, {
    onInvalidate: () => undefined,
    onChatMessage(payload) {
      if (payload.sessionId !== thread) return
      controller.value?.onSocketMessage(payload)
    },
    onStatus(status) {
      if (status === 'connected') void controller.value?.refreshState()
    },
  })
}

async function boot(forceNew = false): Promise<void> {
  initializing.value = true
  initError.value = ''
  try {
    const credential = await ensureStoreInquiryCredential({
      api,
      storage: storageAdapter,
      storeId: storeId.value,
      channel: 'H5',
      forceNew,
    })
    if (disposed) return
    threadId.value = credential.threadId
    const chatController = createGuestChatController({
      api,
      storage: storageAdapter,
      getToken: () => credential.token,
      sessionId: credential.threadId,
      chatKind: 'STORE',
      releaseMedia: (src) => {
        if (src.startsWith('blob:')) URL.revokeObjectURL(src)
      },
    })
    controller.value = chatController
    chatStore.registerController(credential.threadId, chatController)
    startRealtime(credential.token, credential.threadId)
    await chatController.start()
    if (disposed) return
    const snap = chatController.getSnapshot()
    if (snap.phase === 'error') {
      // 咨询线程可能已过期：清掉本地凭证，提示用户重新发起
      clearStoreInquiryCredential(storageAdapter, storeId.value)
      initError.value = snap.error || '联系门店失败，请重试'
      return
    }
    markSeen()
    await scrollToBottom()
  } catch (err) {
    if (disposed) return
    const message = err instanceof Error ? err.message : ''
    initError.value = message || '门店暂未开放在线咨询，请直接致电门店'
  } finally {
    initializing.value = false
  }
}

async function retryInit(): Promise<void> {
  const oldThread = threadId.value
  if (oldThread) {
    chatStore.dispose(oldThread)
    controller.value = null
    threadId.value = null
  }
  connection?.disconnect()
  connection = null
  await boot(true)
}

async function retryLoad(): Promise<void> {
  const c = controller.value
  if (!c) {
    await retryInit()
    return
  }
  await c.start()
  markSeen()
  await scrollToBottom()
}

async function loadOlder(): Promise<void> {
  const c = controller.value
  const el = listRef.value
  if (!c || snapshot.value.loadingOlder) return
  const prevHeight = el?.scrollHeight ?? 0
  const prevTop = el?.scrollTop ?? 0
  await c.loadOlder()
  await nextTick()
  if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight)
}

function reportOutcome(outcome: GuestChatSendOutcome): void {
  switch (outcome) {
    case 'SENT':
      return
    case 'QUEUED':
      toast('网络不可用，消息已保存，联网后自动发送')
      return
    case 'CLOSED':
      toast('本次门店咨询已结束，如需帮助请重新发起', 'error')
      return
    case 'FAILED':
      toast('发送失败，点击气泡可重试', 'error')
      return
    case 'INVALID':
      toast('消息内容不符合要求，请修改后再试', 'error')
      return
    case 'DISABLED':
      toast('门店暂未开放在线咨询，请直接致电门店', 'error')
      return
    case 'NO_TOKEN':
      toast('咨询已过期，请重新联系门店', 'error')
      return
  }
}

async function onSend(text: string): Promise<void> {
  const c = controller.value
  if (!c) return
  draft.value = ''
  c.clearDraft()
  const outcome = await c.sendText(text)
  reportOutcome(outcome)
  await scrollToBottom()
}

async function onSendImage(payload: { file: Blob; previewUrl: string }): Promise<void> {
  const c = controller.value
  if (!c) return
  await scrollToBottom()
  const outcome = await c.sendImage(payload.file, { localPreview: payload.previewUrl })
  reportOutcome(outcome)
  await scrollToBottom()
}

async function onRetry(clientMsgId: string): Promise<void> {
  const c = controller.value
  if (!c) return
  const outcome = await c.retry(clientMsgId)
  reportOutcome(outcome)
}

function pickQuick(chip: string): void {
  const next = appendQuickChatDraft(draft.value, chip, GUEST_CHAT_CONTENT_MAX)
  if (next === draft.value) {
    if (!draft.value.includes(chip)) toast('已达到字数上限，请精简后再添加', 'error')
    return
  }
  draft.value = next
  composerRef.value?.setText(next)
}

function goBack(): void {
  if (window.history.length > 1) router.back()
  else router.replace(storeQuery.data.value?.inquiryEnabled ? `/store/${storeId.value}` : '/contact')
}

watch(controller, (c) => {
  const thread = threadId.value
  if (!c || !thread || draftBoundThread === thread) return
  draftBoundThread = thread
  draft.value = c.readDraft()
})

watch(draft, (value) => {
  if (!threadId.value || draftBoundThread !== threadId.value) return
  controller.value?.saveDraft(value)
})

watch(
  () => snapshot.value.bubbles.length,
  () => {
    markSeen()
    void scrollToBottom()
  },
)

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') return
  const c = controller.value
  if (!c) return
  void c.refreshState()
  void c.flushPending()
  void scrollToBottom()
}

onMounted(() => {
  applyTheme(storeQuery.data.value ?? 'CLASSIC')
  document.addEventListener('visibilitychange', onVisibilityChange)
  void boot()
})

watch(storeQuery.data, (value) => applyTheme(value ?? 'CLASSIC'))

onBeforeUnmount(() => {
  disposed = true
  document.removeEventListener('visibilitychange', onVisibilityChange)
  connection?.disconnect()
  connection = null
  if (threadId.value) chatStore.dispose(threadId.value)
  applyTheme('CLASSIC')
})
</script>

<template>
  <div class="chat-page flex h-[100dvh] flex-col overflow-hidden">
    <header class="glass-header chat-header shrink-0 px-4 py-2.5 safe-top">
      <div class="mx-auto flex w-full max-w-[720px] items-center gap-2.5">
        <button class="press hit-area icon-btn h-9 w-9" aria-label="返回" @click="goBack">
          <AppIcon name="arrow-left" :size="17" />
        </button>
        <div class="min-w-0 flex-1">
          <p class="eyebrow whitespace-nowrap">Contact Store</p>
          <h1 class="type-serif mt-0.5 truncate text-[16px] leading-none">{{ storeName }}</h1>
          <p class="mt-1 truncate text-[11px] leading-none text-[var(--c-muted)]">{{ subtitle }}</p>
        </div>
        <a
          v-if="storeQuery.data.value?.phone"
          :href="`tel:${storeQuery.data.value.phone}`"
          class="press hit-area icon-btn h-9 w-9 shrink-0"
          aria-label="打电话给门店"
        >
          <AppIcon name="phone" :size="17" />
        </a>
      </div>
    </header>

    <div ref="listRef" class="chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
      <div class="mx-auto flex w-full max-w-[720px] flex-col gap-3">
        <div class="rounded-xl border border-[var(--c-border)] bg-[var(--c-surface)]/70 px-3 py-2 text-center text-[11.5px] leading-relaxed text-[var(--c-muted)]">
          <template v-if="storeQuery.data.value?.businessHours">
            营业时间 {{ storeQuery.data.value.businessHours }} · 
          </template>
          订座、包间、菜单等问题都可以先留言，具体预订结果以门店回复为准。
        </div>

        <div v-if="snapshot.closed && !loadingInitial" class="notice notice-warn">
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">本次门店咨询已结束，暂时不能再发消息；如需帮助可重新发起咨询。</span>
          <button class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px]" @click="retryInit">
            重新咨询
          </button>
        </div>
        <div v-else-if="snapshot.enabled === false && !loadingInitial" class="notice notice-warn">
          <AppIcon name="info" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">门店暂未开放在线咨询，可直接致电门店。</span>
        </div>

        <div
          v-if="!snapshot.closed && snapshot.enabled !== false && !snapshot.online && !loadFailed"
          class="notice notice-warn"
        >
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">当前网络不可用{{ snapshot.queuedCount > 0 ? `，${snapshot.queuedCount} 条消息已保存` : '' }}，联网后会自动发送。</span>
        </div>
        <div
          v-else-if="!snapshot.closed && snapshot.enabled !== false && snapshot.queuedCount > 0 && !loadFailed"
          class="notice notice-info"
        >
          <AppIcon name="info" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">有 {{ snapshot.queuedCount }} 条消息等待发送，正在自动补发…</span>
        </div>

        <div v-if="loadingInitial" class="space-y-3 py-2">
          <div class="skeleton h-14 w-[68%] rounded-2xl" />
          <div class="skeleton ml-auto h-10 w-[52%] rounded-2xl" />
        </div>

        <div v-else-if="loadFailed" class="py-10 text-center">
          <p class="text-[13px] leading-relaxed text-[var(--c-muted)]">{{ initError || snapshot.error || '加载失败，请检查网络后重试' }}</p>
          <button class="press btn-secondary mt-3 h-9 px-4 text-[13px]" @click="retryLoad">重新加载</button>
          <a v-if="storeQuery.data.value?.phone" :href="`tel:${storeQuery.data.value.phone}`" class="mt-3 block text-[12.5px] text-[var(--c-primary)]">
            或拨打 {{ storeQuery.data.value.phone }}
          </a>
        </div>

        <template v-else>
          <div v-if="snapshot.hasMore" class="flex justify-center">
            <button class="press px-3 py-1.5 text-[12px] text-[var(--c-muted)] disabled:opacity-50" :disabled="snapshot.loadingOlder" @click="loadOlder">
              {{ snapshot.loadingOlder ? '加载中…' : '加载更早的消息' }}
            </button>
          </div>
          <p v-else-if="snapshot.bubbles.length > 0" class="text-center text-[11px] text-[var(--c-muted)]">没有更早的消息了</p>

          <div v-if="snapshot.bubbles.length === 0 && snapshot.enabled !== false && !snapshot.closed" class="py-8 text-center">
            <span class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--c-primary)]/10 text-[var(--c-primary)]">
              <AppIcon name="service" :size="24" />
            </span>
            <p class="type-serif mt-3 text-[15px]">有订座或其他问题，给门店留言</p>
            <p class="mt-1.5 text-[12.5px] leading-relaxed text-[var(--c-muted)]">
              订座建议告诉我们：日期、时间、人数、姓名和电话，门店看到会回复。
            </p>
          </div>

          <template v-for="row in rows" :key="row.key">
            <div v-if="row.type === 'time'" class="my-0.5 flex justify-center">
              <span class="rounded-full bg-[var(--c-surface-2)] px-2.5 py-0.5 text-[11px] leading-none text-[var(--c-muted)]">{{ row.label }}</span>
            </div>
            <ChatBubble
              v-else
              :bubble="row.bubble"
              :session-id="threadId ?? ''"
              :store-name="storeName"
              :closed="snapshot.closed"
              @retry="onRetry"
              @preview="previewSrc = $event"
            />
          </template>
          <div v-if="!composerVisible" class="h-2" />
        </template>
      </div>
    </div>

    <footer
      v-if="composerVisible"
      class="shrink-0 border-t border-[var(--c-border)] bg-[var(--c-bg)] px-4 pt-2.5 pb-[calc(10px+env(safe-area-inset-bottom))]"
    >
      <div class="mx-auto w-full max-w-[720px]">
        <div class="no-scrollbar -mx-1 mb-2 flex gap-2 overflow-x-auto px-1 pb-0.5" aria-label="快捷输入">
          <button
            v-for="chip in STORE_INQUIRY_QUICK_PHRASES"
            :key="chip"
            type="button"
            class="press shrink-0 rounded-full border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-1.5 text-[12.5px] text-[var(--c-fg)] disabled:opacity-50"
            :disabled="snapshot.enabled === false || snapshot.closed"
            @click="pickQuick(chip)"
          >
            {{ chip }}
          </button>
        </div>
        <ChatComposer
          ref="composerRef"
          v-model="draft"
          :max-length="GUEST_CHAT_CONTENT_MAX"
          :placeholder="
            !snapshot.online
              ? '网络恢复后会自动发送…'
              : snapshot.queuedCount > 0
                ? '正在自动补发，可继续输入…'
                : '想问什么？例如今晚 6 位有包间吗？'
          "
          :disabled="snapshot.enabled === false || snapshot.closed"
          @send="onSend"
          @send-image="onSendImage"
        />
      </div>
    </footer>

    <div
      v-if="previewSrc"
      class="fixed inset-0 z-[70] flex items-center justify-center bg-black/90 p-4"
      role="dialog"
      aria-label="图片预览"
      @click="previewSrc = null"
    >
      <button class="press absolute right-4 top-[calc(16px+env(safe-area-inset-top))] flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white" aria-label="关闭预览" @click.stop="previewSrc = null">
        <AppIcon name="close" :size="17" />
      </button>
      <img :src="previewSrc" alt="图片预览" class="max-h-full max-w-full object-contain" />
    </div>
  </div>
</template>