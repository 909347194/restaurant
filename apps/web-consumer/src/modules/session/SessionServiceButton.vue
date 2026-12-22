<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useGuestChatStore } from '@/stores/guest-chat'
import { useGuestStore } from '@/stores/guest'
import { useServiceCall } from './use-service-call'
import AppIcon from '@/shared/ui/AppIcon.vue'
import BottomSheet from '@/shared/ui/BottomSheet.vue'

const props = withDefaults(
  defineProps<{
    sessionId: string
    storeName?: string
    tableName?: string
    partySize?: number
    /** 父级判定是否可呼（会话 OPEN/SETTLED 且非代客点单） */
    visible?: boolean
    /** 菜单页头用带文字胶囊（图标 + 服务），子页头用紧凑纯图标 */
    pill?: boolean
  }>(),
  { visible: true, pill: false },
)

const router = useRouter()
const guest = useGuestStore()
const chatStore = useGuestChatStore()
const serviceCall = useServiceCall(props.sessionId, () => guest.token ?? null)

const sheetOpen = ref(false)

const snapshot = computed(() => chatStore.snapshot(props.sessionId))
const show = computed(() => props.visible && !guest.staff && !snapshot.value.closed)
const badge = computed(() => (show.value ? chatStore.badgeCount(props.sessionId) : 0))
const badgeLabel = computed(() => (badge.value > 99 ? '99+' : String(badge.value)))
const chatEnabled = computed(() => snapshot.value.enabled === true && !snapshot.value.closed)
const latestReply = computed(() => chatStore.latestReplyText(props.sessionId))

const subtitle = computed(() => {
  const state = snapshot.value.state
  const store = props.storeName || state?.storeName || ''
  const table = props.tableName || state?.tableName || ''
  const size = props.partySize ?? state?.partySize ?? 0
  return [store, table ? `${table} 桌` : '', size ? `${size} 人` : ''].filter(Boolean).join(' · ')
})

function openSheet(): void {
  sheetOpen.value = true
}

function goChat(): void {
  sheetOpen.value = false
  void router.push(`/s/${props.sessionId}/chat`)
}

async function onCallStaff(): Promise<void> {
  const ok = await serviceCall.call()
  if (ok) sheetOpen.value = false
}
</script>

<template>
  <template v-if="show">
    <button
      v-if="pill"
      class="press hit-area icon-btn relative h-8 gap-1 whitespace-nowrap px-2.5"
      style="width: auto"
      aria-label="联系门店 / 呼叫服务"
      @click="openSheet"
    >
      <AppIcon name="service" :size="15" />
      <span class="text-[12px] font-medium">服务</span>
      <span
        v-if="badge > 0"
        class="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--c-accent)] px-1 text-[11px] font-semibold leading-none text-white ring-2 ring-[var(--c-bg)]"
      >
        {{ badgeLabel }}
      </span>
    </button>
    <button
      v-else
      class="press hit-area icon-btn relative h-8 w-8"
      aria-label="联系门店 / 呼叫服务"
      @click="openSheet"
    >
      <AppIcon name="service" :size="15" />
      <span
        v-if="badge > 0"
        class="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--c-accent)] px-1 text-[11px] font-semibold leading-none text-white ring-2 ring-[var(--c-bg)]"
      >
        {{ badgeLabel }}
      </span>
    </button>

    <BottomSheet :open="sheetOpen" title="需要什么帮助？" @close="sheetOpen = false">
      <div class="px-5 pb-5 pt-3">
        <p v-if="subtitle" class="type-serif text-[13px] leading-relaxed text-[var(--c-fg)]">
          {{ subtitle }}
        </p>
        <p class="mt-1 text-[12px] leading-relaxed text-[var(--c-muted)]">
          服务只面向本桌与门店，同桌伙伴都能看到门店回复。
        </p>

        <div class="mt-4 space-y-2.5">
          <!-- 选项一：叫服务员到桌（站内通知，不是拨打电话；服务端 30 秒去重 + 本机 30 秒冷却） -->
          <button
            type="button"
            class="press flex w-full items-center gap-3 rounded-2xl border border-[var(--c-border)] bg-[var(--c-surface)] px-4 py-3.5 text-left disabled:opacity-60"
            :disabled="serviceCall.calling.value || serviceCall.remaining.value > 0"
            @click="onCallStaff"
          >
            <span
              class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--c-primary)]/10 text-[var(--c-primary)]"
            >
              <AppIcon name="bell" :size="17" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-[14px] font-semibold leading-tight">
                {{ serviceCall.calling.value ? '正在通知服务员…' : '叫服务员到桌' }}
              </span>
              <span class="mt-1 block text-[12px] leading-snug text-[var(--c-muted)]">
                <template v-if="serviceCall.remaining.value > 0">
                  已通知门店，{{ serviceCall.remaining.value }}s 后可再按
                </template>
                <template v-else>
                  门店会收到本桌提醒，服务员过来处理<span class="whitespace-nowrap">（不是打电话）</span>
                </template>
              </span>
            </span>
            <AppIcon name="chevron-right" :size="15" class="shrink-0 text-[var(--c-muted)]" />
          </button>

          <!-- 选项二：给门店留言（店内开启时显示；异步留言，不是打电话） -->
          <button
            v-if="chatEnabled"
            type="button"
            class="press relative flex w-full items-center gap-3 rounded-2xl border border-[var(--c-border)] bg-[var(--c-surface)] px-4 py-3.5 text-left"
            @click="goChat"
          >
            <span
              class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--c-accent)]/12 text-[var(--c-accent)]"
            >
              <AppIcon name="chat" :size="17" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-[14px] font-semibold leading-tight">给门店留言</span>
              <span class="mt-1 block truncate text-[12px] leading-snug text-[var(--c-muted)]">
                {{ latestReply ? `最新回复：${latestReply}` : '发文字或图片，服务员看到后在这里回复' }}
              </span>
            </span>
            <span
              v-if="badge > 0"
              class="flex h-[20px] min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--c-accent)] px-1.5 text-[11px] font-semibold leading-none text-white"
            >
              {{ badgeLabel }}
            </span>
            <AppIcon v-else name="chevron-right" :size="15" class="shrink-0 text-[var(--c-muted)]" />
          </button>
        </div>

        <!-- 防误解说明：两项都在小程序/网页内完成，不会拨打电话 -->
        <p class="mt-3 text-[11.5px] leading-relaxed text-[var(--c-muted)]">
          以上都不会拨打门店电话：着急的事用「叫服务员到桌」，其他问题用「给门店留言」。
        </p>
      </div>
    </BottomSheet>
  </template>
</template>