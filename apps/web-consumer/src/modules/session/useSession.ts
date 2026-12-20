import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { consumerQueryKeys } from '@restaurant/consumer-core'
import { consumerApi } from '@/shared/api'
import { useGuestStore } from '@/stores/guest'

/** 桌会话/菜单/购物车查询：三处共用同一 queryKey，实时事件与页面操作统一失效 */
export function useConsumerQueries(sessionIdSource: MaybeRefOrGetter<string>) {
  const guest = useGuestStore()
  const sessionId = computed(() => toValue(sessionIdSource))
  const token = computed(() => guest.token ?? '')

  const sessionQuery = useQuery({
    queryKey: computed(() => consumerQueryKeys.session(sessionId.value)),
    queryFn: () => consumerApi.getSession(token.value),
    enabled: computed(() => !!token.value),
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: false,
  })

  const menuQuery = useQuery({
    queryKey: computed(() => consumerQueryKeys.menu(sessionId.value)),
    queryFn: () => consumerApi.getMenu(token.value),
    enabled: computed(() => !!token.value),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  })

  const cartQuery = useQuery({
    queryKey: computed(() => consumerQueryKeys.cart(sessionId.value)),
    queryFn: () => consumerApi.getCart(token.value),
    enabled: computed(() => !!token.value),
    staleTime: 0,
    refetchInterval: 15_000,
    retry: false,
  })

  const session = computed(() => sessionQuery.data.value ?? null)
  const orderable = computed(
    () => !!session.value && session.value.status === 'OPEN' && session.value.settings.acceptingOrders,
  )

  return { token, sessionQuery, menuQuery, cartQuery, session, orderable }
}
