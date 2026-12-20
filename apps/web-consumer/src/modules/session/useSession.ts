import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { createConsumerQueryOptions, isSessionOrderable } from '@restaurant/consumer-core'
import { consumerApi } from '@/shared/api'
import { useGuestStore } from '@/stores/guest'

/** 桌会话/菜单/购物车查询：queryKey、queryFn 与轮询节奏全部来自 consumer-core，与小程序共用 */
export function useConsumerQueries(sessionIdSource: MaybeRefOrGetter<string>) {
  const guest = useGuestStore()
  const sessionId = computed(() => toValue(sessionIdSource))
  const token = computed(() => guest.token ?? '')

  const optionSet = computed(() =>
    createConsumerQueryOptions(consumerApi, token.value, sessionId.value),
  )
  // staleTime / refetchInterval / retry 是静态配置，取一次即可；queryKey/queryFn 随 token/sessionId 响应式读取
  const timing = optionSet.value
  const enabled = computed(() => Boolean(token.value) && Boolean(sessionId.value))

  const sessionQuery = useQuery({
    queryKey: computed(() => optionSet.value.session.queryKey),
    queryFn: () => optionSet.value.session.queryFn(),
    enabled,
    staleTime: timing.session.staleTime,
    refetchInterval: timing.session.refetchInterval,
    retry: timing.session.retry,
  })

  const menuQuery = useQuery({
    queryKey: computed(() => optionSet.value.menu.queryKey),
    queryFn: () => optionSet.value.menu.queryFn(),
    enabled,
    staleTime: timing.menu.staleTime,
    refetchInterval: timing.menu.refetchInterval,
    retry: timing.menu.retry,
  })

  const cartQuery = useQuery({
    queryKey: computed(() => optionSet.value.cart.queryKey),
    queryFn: () => optionSet.value.cart.queryFn(),
    enabled,
    staleTime: timing.cart.staleTime,
    refetchInterval: timing.cart.refetchInterval,
    retry: timing.cart.retry,
  })

  const session = computed(() => sessionQuery.data.value ?? null)
  const orderable = computed(() => (session.value ? isSessionOrderable(session.value) : false))

  return { token, sessionQuery, menuQuery, cartQuery, session, orderable }
}