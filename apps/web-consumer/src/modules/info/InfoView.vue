<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { backToMenu } from '@/shared/navigation'
import { sessionStatusLabel } from '@restaurant/consumer-core'
import { CONSUMER_THEME_PRESET_LABELS } from '@restaurant/shared/constants'
import { useGuestStore } from '@/stores/guest'
import { applyTheme } from '@/shared/theme'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { useConsumerQueries } from '@/modules/session/useSession'

const route = useRoute()
const router = useRouter()
const guest = useGuestStore()
const sessionId = String(route.params.sessionId ?? '')
const { session } = useConsumerQueries(sessionId)

const openedAtText = computed(() => {
  const iso = session.value?.openedAt
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

function goMenu(): void {
  backToMenu(router, sessionId)
}

function rescan(): void {
  guest.clearCurrent()
  applyTheme('CLASSIC')
  void router.replace('/')
}
</script>

<template>
  <div class="min-h-[100dvh] pb-10">
    <header class="glass-header sticky top-0 z-20 flex items-center gap-3 px-4 py-3 safe-top">
      <button
        class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
        aria-label="返回"
        @click="backToMenu(router, sessionId)"
      >
        <AppIcon name="arrow-left" :size="19" />
      </button>
      <h1 class="text-[16px] font-semibold">门店信息</h1>
    </header>

    <div v-if="!session" class="px-4 pt-4">
      <div class="skeleton h-36 rounded-[26px]" />
      <div class="skeleton mt-3 h-48 rounded-3xl" />
    </div>

    <template v-else>
      <section class="px-4 pt-4">
        <div
          class="relative overflow-hidden rounded-[26px] p-5"
          style="background: linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))"
        >
          <div class="absolute -right-8 -top-8 h-28 w-28 rounded-full bg-white/35" />
          <div class="relative flex items-center gap-3.5">
            <img
              v-if="session.store.logoUrl"
              :src="session.store.logoUrl"
              :alt="session.store.name"
              class="h-14 w-14 shrink-0 rounded-[20px] object-cover shadow-md"
            />
            <div
              v-else
              class="flex h-14 w-14 shrink-0 items-center justify-center rounded-[20px] bg-[var(--c-primary)] text-[22px] font-bold text-[var(--c-on-primary)] shadow-md"
            >
              {{ session.store.name.slice(0, 1) }}
            </div>
            <div class="min-w-0">
              <h2 class="truncate text-[19px] font-bold">{{ session.store.name }}</h2>
              <p class="mt-1 text-[12px] opacity-70">
                {{ CONSUMER_THEME_PRESET_LABELS[session.store.themePreset] }} · {{ session.tableName }} 桌
              </p>
            </div>
          </div>
        </div>
      </section>

      <section class="mt-4 space-y-3 px-4">
        <div class="card divide-y divide-[var(--c-border)] px-4">
          <div class="flex items-start gap-3 py-3.5">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
              <AppIcon name="map-pin" :size="16" />
            </span>
            <div>
              <p class="text-[12px] text-[var(--c-muted)]">门店地址</p>
              <p class="mt-0.5 text-[14px] font-medium leading-relaxed">{{ session.store.address || '暂未填写' }}</p>
            </div>
          </div>
          <div class="flex items-start gap-3 py-3.5">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
              <AppIcon name="clock" :size="16" />
            </span>
            <div>
              <p class="text-[12px] text-[var(--c-muted)]">营业时间</p>
              <p class="mt-0.5 text-[14px] font-medium">{{ session.store.businessHours || '以门店实际为准' }}</p>
            </div>
          </div>
          <a v-if="session.store.phone" :href="`tel:${session.store.phone}`" class="flex items-center gap-3 py-3.5">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
              <AppIcon name="phone" :size="16" />
            </span>
            <div class="flex-1">
              <p class="text-[12px] text-[var(--c-muted)]">联系电话（点击拨打）</p>
              <p class="mt-0.5 text-[14px] font-medium text-[var(--c-primary)]">{{ session.store.phone }}</p>
            </div>
            <AppIcon name="chevron-right" :size="17" class="text-[var(--c-muted)]" />
          </a>
        </div>

        <div v-if="session.settings.announcement" class="card p-4">
          <div class="flex items-start gap-2.5">
            <AppIcon name="sparkle" :size="17" class="mt-0.5 shrink-0 text-[var(--c-primary)]" />
            <div>
              <p class="text-[13px] font-semibold">门店公告</p>
              <p class="mt-1 text-[13px] leading-relaxed text-[var(--c-muted)]">
                {{ session.settings.announcement }}
              </p>
            </div>
          </div>
        </div>

        <div class="card p-4">
          <h3 class="text-[13.5px] font-semibold">本桌用餐信息</h3>
          <div class="mt-3 grid grid-cols-2 gap-y-3 text-[13px]">
            <div>
              <p class="text-[11.5px] text-[var(--c-muted)]">桌号</p>
              <p class="mt-0.5 font-medium">{{ session.tableName }}{{ session.zone ? `（${session.zone}）` : '' }}</p>
            </div>
            <div>
              <p class="text-[11.5px] text-[var(--c-muted)]">就餐人数</p>
              <p class="mt-0.5 font-medium">{{ session.partySize }} 人</p>
            </div>
            <div>
              <p class="text-[11.5px] text-[var(--c-muted)]">开台时间</p>
              <p class="mt-0.5 font-medium">{{ openedAtText }}</p>
            </div>
            <div>
              <p class="text-[11.5px] text-[var(--c-muted)]">当前状态</p>
              <p class="mt-0.5 font-medium">{{ sessionStatusLabel(session.status) }}</p>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2.5">
          <button
            class="press flex items-center justify-center gap-1.5 rounded-full bg-[var(--c-primary)] py-3 text-[14px] font-semibold text-[var(--c-on-primary)] shadow-md"
            @click="goMenu"
          >
            <AppIcon name="bag" :size="17" />
            返回点单
          </button>
          <button
            class="press flex items-center justify-center gap-1.5 rounded-full bg-[var(--c-surface)] py-3 text-[14px] font-medium shadow-sm"
            @click="rescan"
          >
            <AppIcon name="scan" :size="17" />
            重新扫码
          </button>
        </div>
        <p class="pt-2 text-center text-[12px] text-[var(--c-muted)]">如需帮助，请直接呼叫店内服务员</p>
      </section>
    </template>
  </div>
</template>
