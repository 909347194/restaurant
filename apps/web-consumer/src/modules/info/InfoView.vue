<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { backToMenu } from '@/shared/navigation'
import { sessionStatusLabel } from '@restaurant/consumer-core'
import { useGuestStore } from '@/stores/guest'
import { applyTheme } from '@/shared/theme'
import AppIcon from '@/shared/ui/AppIcon.vue'
import { useConsumerQueries } from '@/modules/session/useSession'
import SessionServiceButton from '@/modules/session/SessionServiceButton.vue'

const route = useRoute()
const router = useRouter()
const guest = useGuestStore()
const sessionId = String(route.params.sessionId ?? '')
const { session } = useConsumerQueries(sessionId)
/** 代客点单（App 选桌换票进入）：App WebView 里没有相机可扫码，不显示「重新扫码」 */
const staffMode = computed(() => guest.staff)
const serviceVisible = computed(() => {
  const status = session.value?.status
  return !staffMode.value && (status === 'OPEN' || status === 'SETTLED')
})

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
    <header class="glass-header session-subheader sticky top-0 z-20 flex items-center justify-between gap-3 px-4 py-3 safe-top">
      <div class="flex items-center gap-3">
        <button class="press hit-area icon-btn h-9 w-9" aria-label="返回" @click="backToMenu(router, sessionId)">
          <AppIcon name="arrow-left" :size="17" />
        </button>
        <div>
          <p class="eyebrow">Information</p>
          <h1 class="type-serif mt-1 text-[17px] leading-none">门店信息</h1>
        </div>
      </div>
      <SessionServiceButton
        :session-id="sessionId"
        :store-name="session?.store.name"
        :table-name="session?.tableName"
        :party-size="session?.partySize"
        :visible="serviceVisible"
      />
    </header>

    <div v-if="!session" class="page-frame pt-4">
      <div class="skeleton h-40 rounded-3xl" />
      <div class="skeleton mt-3 h-48 rounded-2xl" />
    </div>

    <template v-else>
      <div class="page-frame">
      <section class="pt-4">
        <div class="hero-panel p-5">
          <span class="hero-watermark" style="right: 8px; bottom: -26px; font-size: 118px" aria-hidden="true">店</span>
          <div class="relative flex items-center gap-4">
            <img
              v-if="session.store.logoUrl"
              :src="session.store.logoUrl"
              :alt="session.store.name"
              class="h-14 w-14 shrink-0 rounded-xl border border-[var(--c-on-primary)]/25 object-cover"
            />
            <div
              v-else
              class="type-serif flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-[var(--c-accent)]/55 bg-[var(--c-on-primary)]/10 text-[22px] text-[var(--c-on-primary)]"
            >
              {{ session.store.name.slice(0, 1) }}
            </div>
            <div class="min-w-0">
              <p class="eyebrow">Table Dining</p>
              <h2 class="type-serif mt-1.5 truncate text-[19px] leading-snug">{{ session.store.name }}</h2>
              <p class="mt-1.5 text-[11px] tracking-[0.08em] text-[var(--c-on-primary)]/68">
                {{ session.tableName }} 桌{{ session.zone ? ` · ${session.zone}` : '' }} · {{ session.partySize }} 人
              </p>
            </div>
          </div>
        </div>
      </section>

      <section class="mt-5 space-y-3">
        <div class="card px-4">
          <div class="flex items-start gap-3 border-b border-[var(--c-border)] py-4">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="map-pin" :size="15" />
            </span>
            <div>
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">门店地址</p>
              <p class="mt-1 text-[14px] font-medium leading-relaxed">{{ session.store.address || '暂未填写' }}</p>
            </div>
          </div>
          <div class="flex items-start gap-3 border-b border-[var(--c-border)] py-4">
            <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="clock" :size="15" />
            </span>
            <div>
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">营业时间</p>
              <p class="mt-1 text-[14px] font-medium tracking-[0.02em]">{{ session.store.businessHours || '以门店实际为准' }}</p>
            </div>
          </div>
          <a
            v-if="session.store.phone"
            :href="`tel:${session.store.phone}`"
            class="press flex items-center gap-3 py-4"
            aria-label="打电话联系门店"
          >
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-accent)]">
              <AppIcon name="phone" :size="15" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">打电话联系门店</p>
              <p class="type-serif mt-1 text-[15px] font-semibold tracking-[0.02em] text-[var(--c-primary)]">{{ session.store.phone }}</p>
            </div>
            <span class="btn-outline-primary inline-flex h-7 shrink-0 items-center gap-1 px-2.5 text-[12px]">
              <AppIcon name="phone" :size="12" />
              拨打
            </span>
          </a>
          <div v-else class="flex items-center gap-3 py-4">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--c-border)] text-[var(--c-muted)]">
              <AppIcon name="phone" :size="15" />
            </span>
            <div class="flex-1">
              <p class="text-[11px] tracking-[0.08em] text-[var(--c-muted)]">打电话联系门店</p>
              <p class="mt-1 text-[13px] text-[var(--c-muted)]">门店暂未配置电话</p>
            </div>
          </div>
        </div>

        <div v-if="session.settings.announcement" class="card p-4">
          <div class="flex items-start gap-3">
            <AppIcon name="sparkle" :size="16" class="mt-0.5 shrink-0 text-[var(--c-accent)]" />
            <div>
              <p class="type-serif text-[14px] font-semibold tracking-[0.04em]">门店公告</p>
              <p class="mt-1.5 text-[12px] leading-[1.8] text-[var(--c-muted)]">
                {{ session.settings.announcement }}
              </p>
            </div>
          </div>
        </div>

        <div class="card p-4">
          <p class="eyebrow">Your Table</p>
          <h3 class="type-serif mt-2 text-[16px] leading-none">本桌用餐信息</h3>
          <div class="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 text-[13px]">
            <div>
              <p class="text-[11px] tracking-[0.06em] text-[var(--c-muted)]">桌号</p>
              <p class="mt-1 font-medium">{{ session.tableName }}{{ session.zone ? `（${session.zone}）` : '' }}</p>
            </div>
            <div>
              <p class="text-[11px] tracking-[0.06em] text-[var(--c-muted)]">就餐人数</p>
              <p class="mt-1 font-medium">{{ session.partySize }} 人</p>
            </div>
            <div>
              <p class="text-[11px] tracking-[0.06em] text-[var(--c-muted)]">开台时间</p>
              <p class="mt-1 font-medium tracking-[0.02em]">{{ openedAtText }}</p>
            </div>
            <div>
              <p class="text-[11px] tracking-[0.06em] text-[var(--c-muted)]">当前状态</p>
              <p class="mt-1 font-medium">{{ sessionStatusLabel(session.status) }}</p>
            </div>
          </div>
        </div>

        <div :class="staffMode ? 'grid grid-cols-1 pt-1' : 'grid grid-cols-2 gap-2.5 pt-1'">
          <button class="press btn-primary" @click="goMenu">
            <AppIcon name="bag" :size="16" />
            返回点单
          </button>
          <button v-if="!staffMode" class="press btn-secondary h-[50px]" @click="rescan">
            <AppIcon name="scan" :size="16" />
            重新扫码
          </button>
        </div>
        <p
          v-if="!staffMode"
          class="pt-2 text-center text-[11px] leading-relaxed tracking-[0.04em] text-[var(--c-muted)]"
        >
          加餐具、催菜等需求请点右上角「服务」联系服务员；直接通话请拨打上方门店电话
        </p>
      </section>
      </div>
    </template>
  </div>
</template>
