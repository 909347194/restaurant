import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue'
import { consumerErrorMessage } from '@restaurant/consumer-core'
import { consumerApi, track } from '@/shared/api'
import { toast } from '@/shared/ui/toast'
import { SERVICE_CALL_COOLDOWN_MS, useGuestChatStore } from '@/stores/guest-chat'

export interface ServiceCallState {
  calling: Ref<boolean>
  /** 冷却剩余秒数（0 = 可再次呼叫） */
  remaining: ComputedRef<number>
  canCall: ComputedRef<boolean>
  /** 呼叫按钮文案：正在通知服务员… / 叫服务员到桌 / 已通知门店（Ns 后可再按） */
  buttonLabel: ComputedRef<string>
  call: () => Promise<boolean>
}

/**
 * 「叫服务员到桌」共享逻辑（站内通知，不是拨打电话）：服务面板、聊天页快捷按钮、状态提示条都走这一份。
 * 服务端有 30 秒去重，本机再加一层同样的冷却（跨组件、跨页面刷新经 sessionStorage 保留），避免连点。
 */
export function useServiceCall(sessionId: string, getToken: () => string | null): ServiceCallState {
  const chatStore = useGuestChatStore()
  const calling = ref(false)
  const nowMs = ref(Date.now())
  let inFlight = false
  let timer: ReturnType<typeof setInterval> | null = null

  const remaining = computed(() => {
    if (!sessionId) return 0
    const until = chatStore.calledAtFor(sessionId) + SERVICE_CALL_COOLDOWN_MS
    const ms = until - nowMs.value
    return ms > 0 ? Math.ceil(ms / 1000) : 0
  })

  watch(
    remaining,
    (value) => {
      if (value > 0 && timer === null) {
        timer = setInterval(() => {
          nowMs.value = Date.now()
        }, 500)
      } else if (value <= 0 && timer !== null) {
        clearInterval(timer)
        timer = null
      }
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    if (timer !== null) clearInterval(timer)
    timer = null
  })

  const canCall = computed(() => !!sessionId && remaining.value === 0 && !calling.value)

  const buttonLabel = computed(() => {
    if (calling.value) return '正在通知服务员…'
    if (remaining.value > 0) return `已通知门店（${remaining.value}s 后可再按）`
    return '叫服务员到桌'
  })

  async function call(): Promise<boolean> {
    if (inFlight || calling.value || remaining.value > 0) return false
    const token = getToken()
    if (!token || !sessionId) return false
    inFlight = true
    calling.value = true
    try {
      const result = await consumerApi.callStaff(token, {})
      toast(result.deduped ? '已提醒过服务员，请稍候' : '已通知服务员，请稍候', 'success')
      track('call_staff', { deduped: result.deduped }, token)
      chatStore.markServiceCalled(sessionId)
      nowMs.value = Date.now()
      return true
    } catch (err) {
      toast(consumerErrorMessage(undefined, err instanceof Error ? err.message : undefined), 'error')
      return false
    } finally {
      inFlight = false
      calling.value = false
    }
  }

  return { calling, remaining, canCall, buttonLabel, call }
}