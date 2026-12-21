<script setup lang="ts">
/**
 * 门店风格与品牌（总部统一治理）：
 * - 总部定规则与素材：选择主题、布局模板、品牌素材、公告，保存即发布并可回滚历史版本；
 * - 顾客端 web-consumer 负责按配置渲染；门店收银台只保留开放/接单/自助开台快捷开关。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import {
  CONSUMER_TEMPLATE_LABELS,
  CONSUMER_THEME_PRESET_LABELS,
  type Store,
  type StoreConsumerSettings,
} from '@restaurant/shared'
import { storeApi } from '../api/store.api'
import ConsumerSettingsDialog from '../components/ConsumerSettingsDialog.vue'

const queryClient = useQueryClient()
const errorText = (err: unknown) => (err instanceof Error ? err.message : '请稍后重试')
const { data: stores, isPending: storesPending, isError: storesError, refetch: refetchStores } = useQuery({
  queryKey: ['stores'],
  queryFn: () => storeApi.stores(),
})
const { data: settingsList, isPending: settingsPending } = useQuery({
  queryKey: ['consumer-settings-overview'],
  queryFn: () => storeApi.consumerSettingsOverview(),
})

const keyword = ref('')
const dialogOpen = ref(false)
const editingStore = ref<Store | null>(null)

type Row = { store: Store; settings: StoreConsumerSettings }
const rows = computed<Row[]>(() => {
  const settingsByStore = new Map((settingsList.value ?? []).map((s) => [s.storeId, s]))
  const kw = keyword.value.trim().toLowerCase()
  return (stores.value ?? [])
    .filter((s) => !kw || s.name.toLowerCase().includes(kw))
    .map((store) => ({
      store,
      settings:
        settingsByStore.get(store.id) ??
        ({
          storeId: store.id,
          orderingEnabled: false,
          acceptingOrders: true,
          allowSelfOpen: true,
          announcement: null,
          themePreset: 'CLASSIC',
          templateKey: 'QUICK_ORDER',
          logoUrl: null,
          coverUrl: null,
          heroTitle: null,
          accentColor: null,
          updatedAt: null,
        } as StoreConsumerSettings),
    }))
})

const pending = computed(() => storesPending.value || settingsPending.value)
const summary = computed(() => {
  const list = rows.value
  return {
    total: list.length,
    enabled: list.filter((r) => r.settings.orderingEnabled).length,
    paused: list.filter((r) => r.settings.orderingEnabled && !r.settings.acceptingOrders).length,
    branded: list.filter(
      (r) =>
        r.settings.logoUrl ||
        r.settings.coverUrl ||
        r.settings.heroTitle ||
        r.settings.accentColor ||
        r.settings.announcement,
    ).length,
  }
})

function openConfig(store: Store): void {
  editingStore.value = store
  dialogOpen.value = true
}

function onSaved(): void {
  void queryClient.invalidateQueries({ queryKey: ['consumer-settings-overview'] })
}

function formatTime(iso: string | null): string {
  if (!iso) return '未发布'
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">门店风格与品牌</h2>
        <p class="text-xs text-muted-foreground">
          总部定规则与素材：统一配置各门店的顾客端主题、布局模板、Logo/封面/主标题、强调色与公告；保存即发布，可按历史版本回滚。
        </p>
      </div>
      <div class="flex shrink-0 gap-2 text-xs text-muted-foreground">
        <span class="rounded-md border bg-card px-3 py-1.5">门店 {{ summary.total }}</span>
        <span class="rounded-md border bg-card px-3 py-1.5">已开启扫码 {{ summary.enabled }}</span>
        <span class="rounded-md border bg-card px-3 py-1.5">品牌已配置 {{ summary.branded }}</span>
      </div>
    </div>

    <div class="rounded-lg border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
      主题、布局模板、品牌素材与公告在本页统一配置，保存即发布到顾客点单端，可按历史版本回滚；
      门店收银台只保留「开启扫码点单 / 正常接单 / 允许自助开台」三个快捷开关，不做完整视觉配置。
    </div>

    <div class="flex items-center gap-2 text-sm">
      <input v-model="keyword" class="h-9 w-56 rounded-md border px-3" placeholder="搜索门店名称" />
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">扫码点单</th>
            <th class="px-3 py-2 font-medium">主题风格</th>
            <th class="px-3 py-2 font-medium">布局模板</th>
            <th class="px-3 py-2 font-medium">品牌素材 / 公告</th>
            <th class="px-3 py-2 font-medium">最近发布</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="pending">
            <td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="storesError">
            <td colspan="7" class="px-3 py-8 text-center text-destructive">
              读取失败：{{ errorText(storesError) }}
              <button type="button" class="ml-2 underline" @click="refetchStores()">重试</button>
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无门店，请先在「组织与门店」新建门店</td>
          </tr>
          <tr v-for="row in rows" v-else :key="row.store.id" class="border-b last:border-b-0">
            <td class="px-3 py-2">
              <div class="font-medium">{{ row.store.name }}</div>
              <div class="text-[11px] text-muted-foreground">{{ row.store.status === 'ACTIVE' ? '正常营业' : '已停用' }}</div>
            </td>
            <td class="px-3 py-2 text-xs">
              <span
                v-if="!row.settings.orderingEnabled"
                class="rounded border px-1.5 py-0.5 text-muted-foreground"
              >未开启</span>
              <span
                v-else-if="!row.settings.acceptingOrders"
                class="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-amber-700"
              >暂停接单</span>
              <span
                v-else
                class="rounded border border-green-500/40 bg-green-500/10 px-1.5 py-0.5 text-green-700"
              >接单中</span>
            </td>
            <td class="px-3 py-2 text-xs">{{ CONSUMER_THEME_PRESET_LABELS[row.settings.themePreset] }}</td>
            <td class="px-3 py-2 text-xs">{{ CONSUMER_TEMPLATE_LABELS[row.settings.templateKey] }}</td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1 text-[11px]">
                <span v-if="row.settings.logoUrl" class="rounded border px-1.5 py-0.5">Logo</span>
                <span v-if="row.settings.coverUrl" class="rounded border px-1.5 py-0.5">封面</span>
                <span v-if="row.settings.heroTitle" class="rounded border px-1.5 py-0.5">主标题</span>
                <span v-if="row.settings.accentColor" class="rounded border px-1.5 py-0.5 font-mono">
                  {{ row.settings.accentColor }}
                </span>
                <span v-if="row.settings.announcement" class="rounded border px-1.5 py-0.5">公告</span>
                <span
                  v-if="!row.settings.logoUrl && !row.settings.coverUrl && !row.settings.heroTitle && !row.settings.accentColor && !row.settings.announcement"
                  class="text-muted-foreground"
                >默认</span>
              </div>
            </td>
            <td class="px-3 py-2 text-xs text-muted-foreground">{{ formatTime(row.settings.updatedAt) }}</td>
            <td class="px-3 py-2">
              <button class="h-8 rounded-md border px-3 text-xs hover:bg-muted" @click="openConfig(row.store)">
                配置风格
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <ConsumerSettingsDialog
      :open="dialogOpen"
      :store="editingStore"
      @close="dialogOpen = false"
      @saved="onSaved"
    />
  </section>
</template>