<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  CONSUMER_CHAT_QUICK_CHIPS,
  appendQuickChatDraft,
  type GuestChatBubble,
  type GuestChatSendOutcome,
  type GuestChatSnapshot,
} from '@restaurant/consumer-core'
import { GUEST_CHAT_CONTENT_MAX } from '@restaurant/shared/constants'
import { backToMenu } from '@/shared/navigation'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { useGuestStore } from '@/stores/guest'
import { useGuestChatStore } from '@/stores/guest-chat'
import { useConsumerQueries } from '@/modules/session/useSession'
import ChatBubble from './ChatBubble.vue'
import ChatComposer from './ChatComposer.vue'

/**
 * 顾客桌台聊天（H5）：
 * - 状态机/乐观发送/重连补拉/未读水位都在 consumer-core 的 createGuestChatController，本页只做展示与交互；
 * - 实时消息由 SessionLayout 的桌会话 socket 转给同一个控制器（聊天页不另建连接）。
 */
const route = useRoute()
const router = useRouter()
const guest = useGuestStore()
const chatStore = useGuestChatStore()
const sessionId = computed(() => String(route.params.sessionId ?? ''))
const { session } = useConsumerQueries(sessionId)

const staffMode = computed(() => guest.staff)
const snapshot = computed<GuestChatSnapshot>(() => chatStore.snapshot(sessionId.value))
const controller = computed(() => {
  // 读取 snapshot 以建立响应式依赖：控制器由父布局 onMounted 创建，创建后这里要能重新取到
  void snapshot.value
  return chatStore.getController(sessionId.value)
})

const listRef = ref<HTMLElement | null>(null)
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null)
const previewSrc = ref<string | null>(null)
const draft = ref('')
let draftBoundSession: string | null = null

const chatState = computed(() => snapshot.value.state)
const storeName = computed(
  () => session.value?.store.name || chatState.value?.storeName || '',
)
const tableName = computed(() => session.value?.tableName || chatState.value?.tableName || '')
const title = computed(() => {
  const parts = [storeName.value, tableName.value ? `${tableName.value} 桌` : ''].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : '联系服务员'
})
const subtitle = computed(() => {
  const parts = [
    storeName.value,
    tableName.value ? `${tableName.value} 桌` : '',
    session.value?.partySize ? `${session.value.partySize} 人` : '',
  ].filter(Boolean)
  return parts.join(' · ')
})

const loadingInitial = computed(
  () => snapshot.value.phase === 'loading' && snapshot.value.bubbles.length === 0,
)
const loadFailed = computed(() => snapshot.value.phase === 'error')
const composerVisible = computed(
  () =>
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
  return sameYear ? `${d.getMonth() + 1}月${d.getDate()}日 ${hm}` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

/** 相邻消息间隔超过 5 分钟插一条时间分隔（首条之前必有一条） */
const rows = computed<ChatRow[]>(() => {
  const out: ChatRow[] = []
  let prevAt: number | null = null
  for (const bubble of snapshot.value.bubbles) {
    const at = new Date(bubble.createdAt).getTime()
    const needTime =
      prevAt === null ||
      !Number.isFinite(at) ||
      Math.abs(at - prevAt) > TIME_GAP_MS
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

async function enter(): Promise<void> {
  const c = controller.value
  if (!c) return
  const phase = c.getSnapshot().phase
  if (phase === 'idle' || phase === 'error') {
    await c.start()
  } else if (phase === 'ready') {
    await c.refreshState()
  }
  markSeen()
  await scrollToBottom()
}

async function retryLoad(): Promise<void> {
  const c = controller.value
  if (!c) return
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

function reportOutcome(outcome: GuestChatSendOutcome, what: string): void {
  switch (outcome) {
    case 'SENT':
      return
    case 'QUEUED':
      toast('网络不可用，消息已保存，联网后自动发送')
      return
    case 'CLOSED':
      toast('本次用餐已结束，消息未发送', 'error')
      return
    case 'FAILED':
      toast(`${what}失败，点击气泡可重试`, 'error')
      return
    case 'INVALID':
      toast('消息内容不符合要求，请修改后再试', 'error')
      return
    case 'DISABLED':
      toast('本店暂未开启在线咨询，可到门店信息拨打门店电话', 'error')
      return
    case 'NO_TOKEN':
      toast('页面已过期，请重新扫码', 'error')
      return
  }
}

async function onSend(text: string): Promise<void> {
  const c = controller.value
  if (!c) return
  // 发送即清空草稿（内容已进入气泡与 outbox，刷新也不会丢）
  draft.value = ''
  c.clearDraft()
  const outcome = await c.sendText(text)
  reportOutcome(outcome, '发送')
  await scrollToBottom()
}

async function onSendImage(payload: { file: Blob; previewUrl: string }): Promise<void> {
  const c = controller.value
  if (!c) return
  await scrollToBottom()
  const outcome = await c.sendImage(payload.file, { localPreview: payload.previewUrl })
  reportOutcome(outcome, '图片发送')
  await scrollToBottom()
}

async function onRetry(clientMsgId: string): Promise<void> {
  const c = controller.value
  if (!c) return
  const outcome = await c.retry(clientMsgId)
  reportOutcome(outcome, '重发')
}

/** 快捷输入只追加到草稿并聚焦，不直接发送；用户可继续编辑 */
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
  backToMenu(router, sessionId.value)
}

// 控制器就绪后绑定本桌草稿；刷新/离开后原样恢复（发送成功即清）
watch(
  controller,
  (c) => {
    if (!c || draftBoundSession === sessionId.value) return
    draftBoundSession = sessionId.value
    draft.value = c.readDraft()
    void enter()
  },
  { immediate: true },
)

watch(draft, (value) => {
  if (draftBoundSession !== sessionId.value) return
  const c = controller.value
  if (c) c.saveDraft(value)
})

watch(sessionId, () => {
  draftBoundSession = null
  const c = controller.value
  if (c) {
    draftBoundSession = sessionId.value
    draft.value = c.readDraft()
  }
})

// 新消息（含员工回复、乐观气泡、重发成功）到达即回到底部并推进已读水位
watch(
  () => snapshot.value.bubbles.length,
  () => {
    markSeen()
    void scrollToBottom()
  },
)

// 会话被关闭（socket 事件或状态刷新）时给出提示并把输入区收起
watch(
  () => snapshot.value.closed,
  (closed) => {
    if (!closed) return
    previewSrc.value = null
    toast('本次用餐已结束，如有需要请重新扫码')
  },
)

</script>

<template>
  <div class="chat-page flex h-[100dvh] flex-col overflow-hidden">
    <header class="glass-header chat-header shrink-0 px-4 py-2.5 safe-top">
      <div class="mx-auto flex w-full max-w-[720px] items-center gap-2.5">
        <button class="press hit-area icon-btn h-9 w-9" aria-label="返回菜单" @click="goBack">
          <AppIcon name="arrow-left" :size="17" />
        </button>
        <div class="min-w-0 flex-1">
          <p class="eyebrow whitespace-nowrap">Service Chat</p>
          <h1 class="type-serif mt-0.5 truncate text-[16px] leading-none">{{ title }}</h1>
        </div>
      </div>
    </header>

    <div
      ref="listRef"
      class="chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
    >
      <div class="mx-auto flex w-full max-w-[720px] flex-col gap-3">
        <!-- 会话关闭 / 未开启在线沟通 -->
        <div v-if="snapshot.closed" class="notice notice-warn">
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">
            本次用餐已结束，暂时不能再发消息{{ staffMode ? '' : '；如需帮助请重新扫码' }}。
          </span>
          <button
            v-if="staffMode"
            class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px]"
            @click="goBack"
          >
            返回菜单
          </button>
        </div>
        <div v-else-if="snapshot.enabled === false" class="notice notice-warn">
          <AppIcon name="info" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">本店暂未开启在线咨询，可到门店信息拨打门店电话，或直接找身边的服务员。</span>
          <button
            class="press btn-outline-primary h-7 shrink-0 px-2.5 text-[12px]"
            @click="router.push(`/s/${sessionId}/info`)"
          >
            门店信息
          </button>
        </div>

        <!-- 弱网/离线：消息先存本机，恢复联网自动补发 -->
        <div
          v-if="!snapshot.closed && snapshot.enabled !== false && !snapshot.online"
          class="notice notice-warn"
        >
          <AppIcon name="warning" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">
            当前网络不可用{{ snapshot.queuedCount > 0 ? `，${snapshot.queuedCount} 条消息已保存` : '' }}，联网后会自动发送。
          </span>
        </div>
        <div
          v-else-if="!snapshot.closed && snapshot.enabled !== false && snapshot.queuedCount > 0"
          class="notice notice-info"
        >
          <AppIcon name="info" :size="15" class="mt-0.5 shrink-0" />
          <span class="flex-1">有 {{ snapshot.queuedCount }} 条消息等待发送，正在自动补发…</span>
        </div>

        <!-- 首次加载骨架 -->
        <div v-if="loadingInitial" class="space-y-3 py-2">
          <div class="skeleton h-16 w-[68%] rounded-2xl" />
          <div class="skeleton ml-auto h-10 w-[52%] rounded-2xl" />
          <div class="skeleton h-12 w-[60%] rounded-2xl" />
        </div>

        <!-- 加载失败 -->
        <div v-else-if="loadFailed" class="py-10 text-center">
          <p class="text-[13px] leading-relaxed text-[var(--c-muted)]">
            {{ snapshot.error || '消息加载失败，请检查网络后重试' }}
          </p>
          <button class="press btn-secondary mt-3 h-9 px-4 text-[13px]" @click="retryLoad">
            重新加载
          </button>
        </div>

        <template v-else>
          <!-- 向上加载更早 -->
          <div v-if="snapshot.hasMore" class="flex justify-center">
            <button
              class="press px-3 py-1.5 text-[12px] text-[var(--c-muted)] disabled:opacity-50"
              :disabled="snapshot.loadingOlder"
              @click="loadOlder"
            >
              {{ snapshot.loadingOlder ? '加载中…' : '加载更早的消息' }}
            </button>
          </div>
          <p
            v-else-if="snapshot.bubbles.length > 0"
            class="text-center text-[11px] text-[var(--c-muted)]"
          >
            没有更早的消息了
          </p>

          <!-- 空状态：说明（快捷输入固定在输入框上方） -->
          <div
            v-if="snapshot.bubbles.length === 0 && snapshot.enabled !== false && !snapshot.closed"
            class="py-8 text-center"
          >
            <span
              class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--c-primary)]/10 text-[var(--c-primary)]"
            >
              <AppIcon name="service" :size="24" />
            </span>
            <p class="type-serif mt-3 text-[15px]">有需要直接说</p>
            <p v-if="subtitle" class="mt-1 text-[12px] text-[var(--c-muted)]">{{ subtitle }}</p>
            <p class="mt-1.5 text-[12.5px] leading-relaxed text-[var(--c-muted)]">
              加餐具、催菜、结账或其它问题，都可以直接问；服务员看到会回复，同桌伙伴也能看到对话。
            </p>
          </div>

          <template v-for="row in rows" :key="row.key">
            <div v-if="row.type === 'time'" class="my-0.5 flex justify-center">
              <span class="rounded-full bg-[var(--c-surface-2)] px-2.5 py-0.5 text-[11px] leading-none text-[var(--c-muted)]">
                {{ row.label }}
              </span>
            </div>
            <ChatBubble
              v-else
              :bubble="row.bubble"
              :session-id="sessionId"
              :store-name="storeName"
              :closed="snapshot.closed"
              @retry="onRetry"
              @preview="previewSrc = $event"
            />
          </template>

          <!-- 只读视图底部留白，避免最后一条贴住底边 -->
          <div v-if="!composerVisible" class="h-2" />
        </template>
      </div>
    </div>

    <!-- 输入区：最多 500 字 / 图片消息 -->
    <footer
      v-if="composerVisible"
      class="shrink-0 border-t border-[var(--c-border)] bg-[var(--c-bg)] px-4 pt-2.5 pb-[calc(10px+env(safe-area-inset-bottom))]"
    >
      <div class="mx-auto w-full max-w-[720px]">
        <!-- 输入框上方快捷语：点击只填入草稿，不直接发送 -->
        <div
          class="no-scrollbar -mx-1 mb-2 flex gap-2 overflow-x-auto px-1 pb-0.5"
          aria-label="快捷输入"
        >
          <button
            v-for="chip in CONSUMER_CHAT_QUICK_CHIPS"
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
                : '输入消息，服务员看到会回复'
          "
          :disabled="snapshot.enabled === false || snapshot.closed"
          @send="onSend"
          @send-image="onSendImage"
        />
      </div>
    </footer>

    <!-- 图片全屏预览 -->
    <div
      v-if="previewSrc"
      class="fixed inset-0 z-[70] flex items-center justify-center bg-black/90 p-4"
      role="dialog"
      aria-label="图片预览"
      @click="previewSrc = null"
    >
      <button
        class="press absolute right-4 top-[calc(16px+env(safe-area-inset-top))] flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white"
        aria-label="关闭预览"
        @click.stop="previewSrc = null"
      >
        <AppIcon name="close" :size="17" />
      </button>
      <img :src="previewSrc" alt="图片预览" class="max-h-full max-w-full object-contain" />
    </div>
  </div>
</template>