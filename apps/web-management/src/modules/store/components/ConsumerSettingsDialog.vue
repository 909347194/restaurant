<script setup lang="ts">
/**
 * 总部统一治理：门店顾客端风格、布局模板、品牌素材与公告配置。
 * - 当前配置 / 发布历史两个页签；右侧 390×680 实时 iframe 预览（未保存修改只影响预览）；
 * - 保存即发布并生成一条配置版本；可按历史版本回滚（回滚同样生成新版本并写操作日志）；
 * - 门店收银台只保留开放/接单/自助开台快捷开关，不能修改这里的品牌与视觉配置。
 */
import { computed, ref, watch } from 'vue'
import { useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  CONSUMER_HERO_TITLE_MAX_LENGTH,
  CONSUMER_TEMPLATE_HINTS,
  CONSUMER_TEMPLATE_KEYS,
  CONSUMER_TEMPLATE_LABELS,
  CONSUMER_THEME_PRESETS,
  CONSUMER_THEME_PRESET_LABELS,
  type ConsumerSettingsRevision,
  type ConsumerTemplateKey,
  type ConsumerThemePreset,
  type Store,
  type StoreConsumerSettings,
} from '@restaurant/shared'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'
import { storeApi } from '../api/store.api'
import { formatBeijingDateTime } from '@/shared/utils/date'

const props = defineProps<{
  open: boolean
  store: Store | null
}>()
const emit = defineEmits<{ close: []; saved: [] }>()

const queryClient = useQueryClient()
const loading = ref(false)
const saving = ref(false)
const rollingBackId = ref<string | null>(null)
const tab = ref<'config' | 'history'>('config')
const revisions = ref<ConsumerSettingsRevision[]>([])
const revisionsLoading = ref(false)

const DEFAULT_ACCENT = '#7A3228'
const form = ref({
  orderingEnabled: false,
  acceptingOrders: true,
  allowSelfOpen: true,
  inquiryEnabled: false,
  announcement: '',
  themePreset: 'CLASSIC' as ConsumerThemePreset,
  templateKey: 'QUICK_ORDER' as ConsumerTemplateKey,
  logoUrl: '',
  coverUrl: '',
  heroTitle: '',
  accentColor: DEFAULT_ACCENT,
})
const accentEnabled = ref(false)

const consumerAppUrl = (
  (import.meta.env.VITE_CONSUMER_APP_URL as string | undefined) ?? 'http://localhost:5175'
).replace(/\/+$/, '')

const previewQuery = ref('')
let previewTimer: ReturnType<typeof setTimeout> | null = null

function buildPreviewQuery(): string {
  const f = form.value
  const params = new URLSearchParams()
  params.set('themePreset', f.themePreset)
  params.set('templateKey', f.templateKey)
  if (f.logoUrl.trim()) params.set('logoUrl', f.logoUrl.trim())
  if (f.coverUrl.trim()) params.set('coverUrl', f.coverUrl.trim())
  if (f.heroTitle.trim()) params.set('heroTitle', f.heroTitle.trim())
  if (accentEnabled.value) params.set('accentColor', f.accentColor)
  if (f.announcement.trim()) params.set('announcement', f.announcement.trim())
  return params.toString()
}

const previewUrl = computed(() => {
  if (!props.store) return ''
  const qs = previewQuery.value
  return `${consumerAppUrl}/preview/${props.store.id}${qs ? `?${qs}` : ''}`
})

watch(
  [form, accentEnabled],
  () => {
    if (!props.open) return
    if (previewTimer) clearTimeout(previewTimer)
    previewTimer = setTimeout(() => {
      previewQuery.value = buildPreviewQuery()
    }, 300)
  },
  { deep: true },
)

function applySettings(settings: StoreConsumerSettings): void {
  form.value = {
    orderingEnabled: settings.orderingEnabled,
    acceptingOrders: settings.acceptingOrders,
    allowSelfOpen: settings.allowSelfOpen,
    inquiryEnabled: settings.inquiryEnabled,
    announcement: settings.announcement ?? '',
    themePreset: settings.themePreset,
    templateKey: settings.templateKey,
    logoUrl: settings.logoUrl ?? '',
    coverUrl: settings.coverUrl ?? '',
    heroTitle: settings.heroTitle ?? '',
    accentColor: settings.accentColor ?? DEFAULT_ACCENT,
  }
  accentEnabled.value = Boolean(settings.accentColor)
  previewQuery.value = buildPreviewQuery()
}

async function loadSettings(): Promise<void> {
  if (!props.store) return
  loading.value = true
  try {
    const settings = await storeApi.consumerSettings(props.store.id)
    applySettings(settings)
  } catch {
    emit('close')
  } finally {
    loading.value = false
  }
}

async function loadRevisions(): Promise<void> {
  if (!props.store) return
  revisionsLoading.value = true
  try {
    revisions.value = await storeApi.consumerSettingsRevisions(props.store.id)
  } catch {
    revisions.value = []
  } finally {
    revisionsLoading.value = false
  }
}

watch(
  () => [props.open, props.store?.id] as const,
  ([open]) => {
    if (!open || !props.store) return
    tab.value = 'config'
    revisions.value = []
    void loadSettings()
    void loadRevisions()
  },
  { immediate: true },
)

async function save(): Promise<void> {
  const target = props.store
  if (!target || saving.value) return
  saving.value = true
  try {
    await storeApi.updateConsumerSettings(target.id, {
      orderingEnabled: form.value.orderingEnabled,
      acceptingOrders: form.value.acceptingOrders,
      allowSelfOpen: form.value.allowSelfOpen,
      inquiryEnabled: form.value.inquiryEnabled,
      announcement: form.value.announcement.trim() || null,
      themePreset: form.value.themePreset,
      templateKey: form.value.templateKey,
      logoUrl: form.value.logoUrl.trim() || null,
      coverUrl: form.value.coverUrl.trim() || null,
      heroTitle: form.value.heroTitle.trim() || null,
      accentColor: accentEnabled.value ? form.value.accentColor : null,
    })
    await queryClient.invalidateQueries({ queryKey: ['consumer-settings-overview'] })
    toast.success(`「${target.name}」顾客端配置已发布并生效`)
    emit('saved')
    emit('close')
  } catch {
    // 请求层已提示
  } finally {
    saving.value = false
  }
}

const SOURCE_LABELS = { HQ: '总部发布', STORE: '门店快捷开关', ROLLBACK: '版本回滚' } as const

function revisionSummary(rev: ConsumerSettingsRevision): string {
  const s = rev.snapshot
  const parts = [
    CONSUMER_THEME_PRESET_LABELS[s.themePreset],
    CONSUMER_TEMPLATE_LABELS[s.templateKey],
    s.accentColor ? `强调色 ${s.accentColor}` : '主题默认色',
  ]
  if (s.logoUrl) parts.push('有 Logo')
  if (s.coverUrl) parts.push('有封面')
  if (s.heroTitle) parts.push(`主标题「${s.heroTitle}」`)
  parts.push(s.orderingEnabled ? '扫码已开启' : '扫码未开启')
  if (s.inquiryEnabled) parts.push('联系门店已开启')
  parts.push(s.acceptingOrders ? '正常接单' : '暂停接单')
  return parts.join(' · ')
}

/** 修订时间：北京时间的「MM-DD HH:mm」（显式 Asia/Shanghai，不随浏览器时区漂移） */
function formatTime(iso: string): string {
  return formatBeijingDateTime(iso).slice(5)
}

/** 回滚是「立即发布」的写操作：先弹确认框（danger 高亮 + loading 防连点），确认后才调接口 */
const pendingRollback = ref<ConsumerSettingsRevision | null>(null)
const rollbackOpen = computed({
  get: () => pendingRollback.value !== null,
  set: (v: boolean) => {
    if (!v) pendingRollback.value = null
  },
})
const rollbackDescription = computed(() => {
  const rev = pendingRollback.value
  const target = props.store
  if (!rev || !target) return ''
  return `确认将「${target.name}」的顾客端配置回滚到 v${rev.version}？回滚会作为一个新版本立即发布并生效。`
})
function rollback(rev: ConsumerSettingsRevision): void {
  if (!props.store || rollingBackId.value) return
  pendingRollback.value = rev
}
async function confirmRollback(): Promise<void> {
  const rev = pendingRollback.value
  const target = props.store
  if (!rev || !target || rollingBackId.value) return
  rollingBackId.value = rev.id
  try {
    const settings = await storeApi.rollbackConsumerSettings(target.id, { revisionId: rev.id })
    applySettings(settings)
    await Promise.all([
      loadRevisions(),
      queryClient.invalidateQueries({ queryKey: ['consumer-settings-overview'] }),
    ])
    toast.success(`已回滚并发布 v${rev.version} 的配置`)
    pendingRollback.value = null
    emit('saved')
    tab.value = 'config'
  } catch {
    // 请求层已提示
  } finally {
    rollingBackId.value = null
  }
}
</script>

<template>
  <div v-if="open && store" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <form
      class="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border bg-card shadow-lg"
      @submit.prevent="save"
    >
      <div class="flex items-start justify-between gap-4 border-b px-6 py-4">
        <div>
          <h3 class="text-base font-semibold">门店风格与品牌 · {{ store.name }}</h3>
          <p class="mt-1 text-xs text-muted-foreground">
            总部定规则与素材：统一配置主题、布局模板、品牌素材与公告；保存即发布并生成版本，可按历史版本回滚。
          </p>
        </div>
        <button type="button" class="h-8 rounded-md border px-3 text-xs" @click="emit('close')">关闭</button>
      </div>

      <div v-if="loading" class="py-16 text-center text-sm text-muted-foreground">加载中…</div>
      <div v-else class="grid min-h-0 flex-1 gap-6 overflow-y-auto p-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div class="flex min-w-0 flex-col gap-4 text-sm">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="rounded-md px-3 py-1.5 text-xs font-medium"
              :class="tab === 'config' ? 'bg-primary text-primary-foreground' : 'border text-muted-foreground'"
              @click="tab = 'config'"
            >当前配置</button>
            <button
              type="button"
              class="rounded-md px-3 py-1.5 text-xs font-medium"
              :class="tab === 'history' ? 'bg-primary text-primary-foreground' : 'border text-muted-foreground'"
              @click="tab = 'history'"
            >发布历史（{{ revisions.length }}）</button>
          </div>

          <template v-if="tab === 'config'">
            <section class="space-y-3 rounded-lg border p-4">
              <h4 class="text-sm font-semibold">开放与接单</h4>
              <label class="flex items-center justify-between gap-3">
                <span>
                  <span class="font-medium">开启扫码点单</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground">关闭后顾客扫码会提示暂未开放，不影响店内员工点单</span>
                </span>
                <input v-model="form.orderingEnabled" type="checkbox" class="h-4 w-4" />
              </label>
              <label class="flex items-center justify-between gap-3">
                <span>
                  <span class="font-medium">正常接单</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground">高峰/临时情况可暂停接单，顾客仍可查看已下单内容</span>
                </span>
                <input v-model="form.acceptingOrders" type="checkbox" class="h-4 w-4" />
              </label>
              <label class="flex items-center justify-between gap-3">
                <span>
                  <span class="font-medium">允许顾客自助开台</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground">关闭后需服务员先开台，顾客扫码才能加入点单</span>
                </span>
                <input v-model="form.allowSelfOpen" type="checkbox" class="h-4 w-4" />
              </label>
              <label class="flex items-center justify-between gap-3">
                <span>
                  <span class="font-medium">开启「联系门店」在线咨询</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground">开启后顾客无需扫码，可在顾客端选择本店咨询订座、包间、菜单，员工在 App「门店咨询」回复</span>
                </span>
                <input v-model="form.inquiryEnabled" type="checkbox" class="h-4 w-4" />
              </label>
            </section>

            <section class="space-y-3 rounded-lg border p-4">
              <h4 class="text-sm font-semibold">主题与布局模板</h4>
              <label class="flex flex-col gap-1">
                <span>页面主题风格</span>
                <select v-model="form.themePreset" class="h-9 rounded-md border bg-background px-2">
                  <option v-for="preset in CONSUMER_THEME_PRESETS" :key="preset" :value="preset">
                    {{ CONSUMER_THEME_PRESET_LABELS[preset] }}
                  </option>
                </select>
              </label>
              <label class="flex flex-col gap-1">
                <span>业态布局模板</span>
                <select v-model="form.templateKey" class="h-9 rounded-md border bg-background px-2">
                  <option v-for="key in CONSUMER_TEMPLATE_KEYS" :key="key" :value="key">
                    {{ CONSUMER_TEMPLATE_LABELS[key] }}
                  </option>
                </select>
                <span class="text-xs text-muted-foreground">{{ CONSUMER_TEMPLATE_HINTS[form.templateKey] }}</span>
              </label>
              <label class="flex items-center justify-between gap-3">
                <span>
                  <span class="font-medium">自定义强调色</span>
                  <span class="mt-0.5 block text-xs text-muted-foreground">可选，覆盖主题主色；会自动匹配按钮文字对比色</span>
                </span>
                <input v-model="accentEnabled" type="checkbox" class="h-4 w-4" />
              </label>
              <div v-if="accentEnabled" class="flex items-center gap-2">
                <input v-model="form.accentColor" type="color" class="h-9 w-12 rounded border bg-background p-0.5" />
                <input
                  v-model="form.accentColor"
                  type="text"
                  maxlength="7"
                  pattern="^#[0-9A-Fa-f]{6}$"
                  class="h-9 w-28 rounded-md border bg-background px-2 font-mono text-xs"
                />
                <span class="text-xs text-muted-foreground">格式 #RRGGBB</span>
              </div>
            </section>

            <section class="space-y-3 rounded-lg border p-4">
              <h4 class="text-sm font-semibold">门店品牌素材与公告</h4>
              <label class="flex flex-col gap-1">
                <span>品牌 Logo 图片地址（选填）</span>
                <input
                  v-model="form.logoUrl"
                  type="url"
                  placeholder="https://cdn.example.com/store/logo.png"
                  class="h-9 rounded-md border bg-background px-3"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span>门店封面图地址（选填）</span>
                <input
                  v-model="form.coverUrl"
                  type="url"
                  placeholder="https://cdn.example.com/store/cover.jpg"
                  class="h-9 rounded-md border bg-background px-3"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span>门店主标题（选填，最多 {{ CONSUMER_HERO_TITLE_MAX_LENGTH }} 字）</span>
                <input
                  v-model="form.heroTitle"
                  type="text"
                  :maxlength="CONSUMER_HERO_TITLE_MAX_LENGTH"
                  placeholder="如：炭火现烤 · 聚餐首选"
                  class="h-9 rounded-md border bg-background px-3"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span>门店公告（选填，最多 200 字）</span>
                <textarea
                  v-model="form.announcement"
                  rows="3"
                  maxlength="200"
                  placeholder="如：本店招牌现点现做，请耐心等待～"
                  class="rounded-md border bg-background px-3 py-2 text-sm"
                />
              </label>
              <p class="text-xs text-muted-foreground">
                图片请使用 https 公网地址；暂不支持后台上传文件，可先上传至对象存储 / 图床后粘贴链接。
              </p>
            </section>
          </template>

          <template v-else>
            <div v-if="revisionsLoading" class="rounded-lg border py-10 text-center text-xs text-muted-foreground">加载发布历史…</div>
            <div v-else-if="revisions.length === 0" class="rounded-lg border py-10 text-center text-xs text-muted-foreground">
              暂无发布记录；首次保存配置后会生成 v1 版本。
            </div>
            <ul v-else class="space-y-2">
              <li
                v-for="rev in revisions"
                :key="rev.id"
                class="rounded-lg border p-3"
              >
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2 text-xs">
                      <span class="font-semibold">v{{ rev.version }}</span>
                      <span
                        class="rounded border px-1.5 py-0.5"
                        :class="rev.source === 'ROLLBACK' ? 'border-amber-500/40 text-amber-700' : rev.source === 'STORE' ? 'border-blue-500/40 text-blue-700' : 'border-primary/40 text-primary'"
                      >{{ SOURCE_LABELS[rev.source] }}</span>
                      <span class="text-muted-foreground">{{ formatTime(rev.createdAt) }}</span>
                      <span v-if="rev.operatorName" class="text-muted-foreground">· {{ rev.operatorName }}</span>
                    </div>
                    <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ revisionSummary(rev) }}</p>
                    <p v-if="rev.note" class="mt-1 text-xs text-amber-700">{{ rev.note }}</p>
                  </div>
                  <button
                    type="button"
                    class="h-8 shrink-0 rounded-md border px-3 text-xs hover:bg-muted disabled:opacity-50"
                    :disabled="rollingBackId !== null"
                    @click="rollback(rev)"
                  >{{ rollingBackId === rev.id ? '回滚中…' : '回滚到此版本' }}</button>
                </div>
              </li>
            </ul>
          </template>
        </div>

        <div class="hidden flex-col items-center lg:flex">
          <div class="mb-2 flex w-[390px] items-center justify-between text-xs text-muted-foreground">
            <span>顾客端实时预览（390 × 680）</span>
            <a :href="previewUrl" target="_blank" rel="noreferrer" class="text-primary hover:underline">新窗口打开</a>
          </div>
          <iframe
            v-if="previewUrl"
            :key="previewUrl"
            :src="previewUrl"
            title="顾客端风格预览"
            class="h-[680px] w-[390px] rounded-[28px] border bg-background shadow-xl"
          />
          <p class="mt-3 w-[390px] text-xs leading-relaxed text-muted-foreground">
            预览中的菜品为示例占位；实际营业菜单、库存与价格以门店上架商品为准。未保存的修改仅影响预览，不会写入门店。
          </p>
        </div>
      </div>

      <div class="flex items-center justify-between gap-3 border-t px-6 py-4">
        <span class="text-xs text-muted-foreground">保存即发布并生成新版本，配置变更会写入操作日志；门店收银台只能调整开放/接单/自助开台开关。</span>
        <div class="flex gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="emit('close')">取消</button>
          <button
            type="submit"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="loading || saving || tab === 'history'"
            :title="tab === 'history' ? '请先切回「当前配置」再发布' : undefined"
          >{{ saving ? '发布中…' : '保存并发布' }}</button>
        </div>
      </div>
    </form>

    <ConfirmDialog
      v-model:open="rollbackOpen"
      title="回滚并发布配置"
      :description="rollbackDescription"
      confirm-text="确认回滚"
      danger
      :loading="rollingBackId !== null"
      @confirm="confirmRollback"
    />
  </div>
</template>