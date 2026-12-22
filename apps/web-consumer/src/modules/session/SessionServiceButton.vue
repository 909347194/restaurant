<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useGuestChatStore } from '@/stores/guest-chat'
import { useGuestStore } from '@/stores/guest'
import { toast } from '@/shared/ui/toast'
import AppIcon from '@/shared/ui/AppIcon.vue'

/**
 * 顾客端「服务」入口：点一下直接进入本桌会话（向服务员求助 / 咨询 / 催菜 / 加餐具等）。
 * - 不再单设「叫服务员到桌」按钮：求助与留言统一在聊天里表达，服务员回复也留在聊天记录；
 * - 未读角标 / 最新回复摘要来自 guest-chat 控制器快照；
 * - 本店未开启在线沟通时只提示，不提供其它通道。
 */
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

const snapshot = computed(() => chatStore.snapshot(props.sessionId))
const show = computed(() => props.visible && !guest.staff && !snapshot.value.closed)
const badge = computed(() => (show.value ? chatStore.badgeCount(props.sessionId) : 0))
const badgeLabel = computed(() => (badge.value > 99 ? '99+' : String(badge.value)))
const chatEnabled = computed(() => snapshot.value.enabled === true && !snapshot.value.closed)

function onOpen(): void {
  if (!chatEnabled.value) {
    toast('本店暂未开启在线咨询，请直接联系身边的服务员')
    return
  }
  void router.push(`/s/${props.sessionId}/chat`)
}
</script>

<template>
  <template v-if="show">
    <button
      v-if="pill"
      class="press hit-area icon-btn relative h-8 gap-1 whitespace-nowrap px-2.5"
      style="width: auto"
      aria-label="联系服务员（求助 / 咨询）"
      @click="onOpen"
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
      aria-label="联系服务员（求助 / 咨询）"
      @click="onOpen"
    >
      <AppIcon name="service" :size="15" />
      <span
        v-if="badge > 0"
        class="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--c-accent)] px-1 text-[11px] font-semibold leading-none text-white ring-2 ring-[var(--c-bg)]"
      >
        {{ badgeLabel }}
      </span>
    </button>
  </template>
</template>
