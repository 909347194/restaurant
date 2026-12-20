<script setup lang="ts">
/**
 * 总部管理后台内嵌的门店风格预览（只读）：
 * - 支持通过 query 覆盖尚未保存的主题/模板/品牌素材，便于配置时实时预览；
 * - 仅展示门店品牌与布局示例，不创建桌会话、不写任何数据；
 * - 未传或非法参数自动回退到门店已发布配置 / 默认模板。
 */
import { computed, onBeforeUnmount, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { CONSUMER_TEMPLATE_LABELS, CONSUMER_THEME_PRESETS, CONSUMER_THEME_PRESET_LABELS } from '@restaurant/shared/constants'
import type { ConsumerStorePublic, ConsumerTemplateKey, ConsumerThemePreset } from '@restaurant/shared'
import { consumerApi } from '@/shared/api'
import { applyTheme } from '@/shared/theme'
import { resolveTemplateKey } from '@/shared/templates'
import AppIcon from '@/shared/ui/AppIcon.vue'

const route = useRoute()
const storeId = computed(() => String(route.params.storeId ?? ''))

function queryText(name: string): string | null {
  const raw = route.query[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

const storeQuery = useQuery({
  queryKey: computed(() => ['consumer-preview-store', storeId.value]),
  queryFn: () => consumerApi.getStore(storeId.value),
  enabled: computed(() => !!storeId.value),
  retry: false,
})

const store = computed(() => storeQuery.data.value ?? null)

function pickTheme(base: ConsumerStorePublic | null): ConsumerThemePreset {
  const raw = queryText('themePreset')
  if (raw && (CONSUMER_THEME_PRESETS as readonly string[]).includes(raw)) return raw as ConsumerThemePreset
  return base?.themePreset ?? 'CLASSIC'
}

const preview = computed<ConsumerStorePublic | null>(() => {
  const base = store.value
  if (!base) return null
  return {
    ...base,
    name: queryText('name') ?? base.name,
    themePreset: pickTheme(base),
    templateKey: resolveTemplateKey(queryText('templateKey') ?? base.templateKey) as ConsumerTemplateKey,
    logoUrl: route.query.logoUrl !== undefined ? queryText('logoUrl') : base.logoUrl,
    coverUrl: route.query.coverUrl !== undefined ? queryText('coverUrl') : base.coverUrl,
    heroTitle: route.query.heroTitle !== undefined ? queryText('heroTitle') : base.heroTitle,
    accentColor: route.query.accentColor !== undefined ? queryText('accentColor') : base.accentColor,
    announcement:
      route.query.announcement !== undefined ? queryText('announcement') : base.announcement,
  }
})

const templateKey = computed(() => resolveTemplateKey(preview.value?.templateKey))
const isGroup = computed(() => templateKey.value === 'GROUP_DINING')

const sampleItems = [
  { name: '招牌拼盘', desc: '门店招牌组合，适合多人分享', price: '¥68.00', tone: 'from-[var(--c-primary-weak)] to-[var(--c-surface-2)]' },
  { name: '现烤招牌菜', desc: '现点现做，香气十足', price: '¥48.00', tone: 'from-[var(--c-hero-from)] to-[var(--c-surface-2)]' },
  { name: '手作饮品', desc: '解腻清爽，冰热可选', price: '¥18.00', tone: 'from-[var(--c-surface-2)] to-[var(--c-primary-weak)]' },
]

watch(
  preview,
  (value) => {
    applyTheme(value ?? 'CLASSIC')
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  applyTheme('CLASSIC')
})
</script>

<template>
  <div class="min-h-[100dvh] bg-[var(--c-bg)] pb-24">
    <!-- 预览提示条 -->
    <div class="flex items-center justify-between bg-[var(--c-text)] px-4 py-2 text-[11px] font-medium text-[var(--c-bg)]">
      <span class="inline-flex items-center gap-1.5">
        <AppIcon name="eye" :size="13" />
        门店风格预览
      </span>
      <span class="opacity-70">示例菜品仅用于预览效果</span>
    </div>

    <div v-if="storeQuery.isPending.value" class="space-y-4 p-4">
      <div class="skeleton h-48 rounded-[28px]" />
      <div class="skeleton h-24 rounded-3xl" />
      <div class="skeleton h-24 rounded-3xl" />
    </div>

    <div v-else-if="storeQuery.isError.value || !preview" class="flex flex-col items-center px-6 pt-20 text-center">
      <div class="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--c-surface-2)] text-[var(--c-muted)]">
        <AppIcon name="store" :size="30" />
      </div>
      <p class="mt-4 text-[17px] font-semibold">无法预览该门店</p>
      <p class="mt-1 text-[13px] text-[var(--c-muted)]">请确认门店存在后重试</p>
    </div>

    <template v-else>
      <!-- 品牌头图 -->
      <section class="px-4 pt-4">
        <div
          class="relative min-h-[190px] overflow-hidden rounded-[28px] p-6"
          style="background: linear-gradient(150deg, var(--c-hero-from), var(--c-hero-to))"
        >
          <img
            v-if="preview.coverUrl"
            :src="preview.coverUrl"
            :alt="preview.name"
            class="absolute inset-0 h-full w-full object-cover"
          />
          <div
            v-if="preview.coverUrl"
            class="absolute inset-0 bg-gradient-to-r from-[var(--c-bg)]/90 via-[var(--c-bg)]/60 to-[var(--c-bg)]/10"
          />
          <div class="absolute -right-10 -top-10 h-36 w-36 rounded-full bg-white/35" />
          <div class="relative">
            <div class="flex items-center gap-4">
              <img
                v-if="preview.logoUrl"
                :src="preview.logoUrl"
                :alt="preview.name"
                class="h-16 w-16 shrink-0 rounded-[22px] object-cover shadow-lg"
              />
              <div
                v-else
                class="flex h-16 w-16 shrink-0 items-center justify-center rounded-[22px] bg-[var(--c-primary)] text-[26px] font-bold text-[var(--c-on-primary)] shadow-lg"
              >
                {{ preview.name.slice(0, 1) }}
              </div>
              <div class="min-w-0">
                <h1 class="truncate text-[22px] font-bold leading-snug">{{ preview.name }}</h1>
                <p class="mt-1 text-[13px] font-medium text-[var(--c-text)]/80">
                  {{ preview.heroTitle || '欢迎光临，扫码点单' }}
                </p>
                <div class="mt-2 flex flex-wrap gap-1.5">
                  <span class="inline-block rounded-full bg-white/60 px-2.5 py-0.5 text-[11px] font-medium">
                    {{ CONSUMER_THEME_PRESET_LABELS[preview.themePreset] }}
                  </span>
                  <span class="inline-block rounded-full bg-white/60 px-2.5 py-0.5 text-[11px] font-medium">
                    {{ CONSUMER_TEMPLATE_LABELS[preview.templateKey] }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-if="preview.announcement" class="mt-4 px-4">
        <div class="flex items-start gap-2 rounded-2xl bg-[var(--c-primary-weak)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--c-primary)]">
          <AppIcon name="sparkle" :size="16" class="mt-0.5 shrink-0" />
          <p>{{ preview.announcement }}</p>
        </div>
      </section>

      <!-- 聚餐模板示例 -->
      <template v-if="isGroup">
        <div class="mx-4 mt-4 flex items-center gap-3 rounded-3xl bg-[var(--c-primary)] px-4 py-3.5 text-[var(--c-on-primary)] shadow-md">
          <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white/15">
            <AppIcon name="sparkle" :size="20" />
          </span>
          <div class="min-w-0">
            <p class="truncate text-[15px] font-bold">{{ preview.heroTitle || '多人聚餐 · 同桌共享购物车' }}</p>
            <p class="mt-0.5 text-[11.5px] opacity-80">左侧选分类，右侧看菜品 · 同桌购物车实时同步</p>
          </div>
        </div>

        <div class="flex items-start gap-2.5 px-3 pt-3">
          <nav class="flex w-[74px] shrink-0 flex-col gap-1.5">
            <span class="rounded-2xl bg-[var(--c-primary)] px-2 py-2.5 text-center text-[12px] font-medium leading-tight text-[var(--c-on-primary)] shadow-sm">全部</span>
            <span class="rounded-2xl bg-[var(--c-surface)] px-2 py-2.5 text-center text-[12px] font-medium leading-tight shadow-sm">招牌菜</span>
            <span class="rounded-2xl bg-[var(--c-surface)] px-2 py-2.5 text-center text-[12px] font-medium leading-tight shadow-sm">主食</span>
            <span class="rounded-2xl bg-[var(--c-surface)] px-2 py-2.5 text-center text-[12px] font-medium leading-tight shadow-sm">饮品</span>
          </nav>
          <div class="min-w-0 flex-1 space-y-2.5">
            <div class="flex items-center gap-2 px-0.5">
              <h2 class="text-[15px] font-bold">招牌推荐</h2>
              <span class="text-[11px] text-[var(--c-muted)]">3 道</span>
            </div>
            <article v-for="item in sampleItems" :key="item.name" class="card overflow-hidden">
              <div class="relative flex h-[124px] items-center justify-center bg-gradient-to-br" :class="item.tone">
                <span class="text-[38px] font-bold text-[var(--c-primary)]/60">{{ item.name.slice(0, 1) }}</span>
              </div>
              <div class="flex items-end justify-between gap-2 p-3">
                <div class="min-w-0">
                  <h3 class="truncate text-[14.5px] font-semibold">{{ item.name }}</h3>
                  <p class="mt-1 truncate text-[11.5px] text-[var(--c-muted)]">{{ item.desc }}</p>
                  <p class="mt-1.5 text-[15px] font-bold text-[var(--c-primary)]">{{ item.price }}</p>
                </div>
                <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md">
                  <AppIcon name="plus" :size="18" />
                </span>
              </div>
            </article>
          </div>
        </div>
      </template>

      <!-- 快捷点单模板示例 -->
      <template v-else>
        <nav class="no-scrollbar mt-4 flex gap-2 overflow-x-auto px-4 py-1">
          <span class="shrink-0 rounded-full bg-[var(--c-primary)] px-6 py-2 text-[13px] font-medium text-[var(--c-on-primary)] shadow-sm">全部</span>
          <span class="shrink-0 rounded-full bg-[var(--c-surface)] px-4 py-2 text-[13px] font-medium shadow-sm">招牌菜</span>
          <span class="shrink-0 rounded-full bg-[var(--c-surface)] px-4 py-2 text-[13px] font-medium shadow-sm">主食</span>
          <span class="shrink-0 rounded-full bg-[var(--c-surface)] px-4 py-2 text-[13px] font-medium shadow-sm">饮品</span>
        </nav>
        <section class="mt-3 space-y-2.5 px-4">
          <div class="mb-2 flex items-center gap-2 px-1">
            <h2 class="text-[16px] font-bold">招牌推荐</h2>
            <span class="text-[11.5px] text-[var(--c-muted)]">3 道</span>
          </div>
          <article v-for="item in sampleItems" :key="item.name" class="card flex gap-3 p-3">
            <div class="flex h-[88px] w-[88px] shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br" :class="item.tone">
              <span class="text-[30px] font-bold text-[var(--c-primary)]/60">{{ item.name.slice(0, 1) }}</span>
            </div>
            <div class="flex min-w-0 flex-1 flex-col">
              <h3 class="truncate text-[15px] font-semibold">{{ item.name }}</h3>
              <p class="mt-1 truncate text-[12px] text-[var(--c-muted)]">{{ item.desc }}</p>
              <div class="mt-auto flex items-end justify-between gap-2 pt-2">
                <p class="text-[16px] font-bold text-[var(--c-primary)]">{{ item.price }}</p>
                <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md">
                  <AppIcon name="plus" :size="18" />
                </span>
              </div>
            </div>
          </article>
        </section>
      </template>

      <p class="mt-5 pb-4 text-center text-[11.5px] text-[var(--c-muted)]/70">
        示例菜品仅用于预览门店视觉与布局 · 实际菜单以门店上架商品为准
      </p>
    </template>

    <!-- 示例购物车栏 -->
    <div class="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 px-4 pb-3 safe-bottom pointer-events-none">
      <div class="pointer-events-none flex items-center gap-3 rounded-full bg-[var(--c-surface)] p-2 pl-4 shadow-2xl ring-1 ring-black/5">
        <span class="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)]">
          <AppIcon name="bag" :size="21" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-[16px] font-bold leading-none">¥0.00</p>
          <p class="mt-1 truncate text-[11px] text-[var(--c-muted)]">同桌共享购物车 · 0 件</p>
        </div>
        <span class="flex h-11 shrink-0 items-center rounded-full bg-[var(--c-surface-2)] px-5 text-[14px] font-semibold text-[var(--c-muted)]">
          去购物车
        </span>
      </div>
    </div>
  </div>
</template>
