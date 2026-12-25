<script setup lang="ts">
/**
 * 打印模板（门店打印内容配置）：门店级一份，云端保存，任务入队时快照进 payload.printSettings。
 * - 抬头附注：店名下方（地址 / 订餐电话），最多 2 行居中展示；
 * - 结账单页脚 / 后厨单页脚：留空 = 不打印该栏；结账单恒在收款成功时出，后厨单按门店「出单时机」出；
 * - 打印份数：结账单 / 后厨单各 1-3 份（每份一条独立打印任务，可分别追溯与补打）；
 * - 独立单据开关：加菜单 / 退菜单 / 预结单 / 压桌单各一个开关；加菜单关闭回退普通后厨单，其余关闭则不出纸；
 * - 修改只影响之后新建的打印任务；已入队/历史任务与补打仍按当时快照出纸。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PRINT_CONTENT_DEFAULTS,
  PRINT_COPIES_MAX,
  PRINT_COPIES_MIN,
  type PrintContentSettings,
  type UpdatePrintContentSettingsInput,
} from '@restaurant/shared'
import { useStoreContext } from '@/modules/store/store-context'
import { printApi } from '../api/print.api'
import PrintCopyDialog from '../components/PrintCopyDialog.vue'

const { storeList, isCrossStore, storeId } = useStoreContext({ requireStore: true })

const currentStore = computed(() => storeList.value.find((s) => s.id === storeId.value) ?? null)
const copiesOptions = Array.from(
  { length: PRINT_COPIES_MAX - PRINT_COPIES_MIN + 1 },
  (_, i) => PRINT_COPIES_MIN + i,
)

const queryClient = useQueryClient()
const { data, isPending, isError, error, refetch, isFetching } = useQuery({
  queryKey: computed(() => ['print-content-settings', storeId.value]),
  queryFn: () => printApi.contentSettings(storeId.value),
  enabled: computed(() => Boolean(storeId.value)),
})

interface FormState {
  headerNote: string
  receiptFooter: string
  kitchenFooter: string
  receiptCopies: number
  kitchenCopies: number
  addTicketEnabled: boolean
  voidTicketEnabled: boolean
  precheckEnabled: boolean
  tableTicketEnabled: boolean
}
const form = ref<FormState>({ ...PRINT_CONTENT_DEFAULTS })
const savedSnapshot = ref<FormState>({ ...PRINT_CONTENT_DEFAULTS })
const saving = ref(false)

function applySettings(settings: PrintContentSettings): void {
  const next: FormState = {
    headerNote: settings.headerNote,
    receiptFooter: settings.receiptFooter,
    kitchenFooter: settings.kitchenFooter,
    receiptCopies: settings.receiptCopies,
    kitchenCopies: settings.kitchenCopies,
    addTicketEnabled: settings.addTicketEnabled,
    voidTicketEnabled: settings.voidTicketEnabled,
    precheckEnabled: settings.precheckEnabled,
    tableTicketEnabled: settings.tableTicketEnabled,
  }
  form.value = { ...next }
  savedSnapshot.value = { ...next }
}

watch(
  () => data.value,
  (value) => {
    if (value) applySettings(value)
  },
  { immediate: true },
)

const dirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(savedSnapshot.value))
const headerLines = computed(() =>
  form.value.headerNote
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean),
)
const headerTooManyLines = computed(() => headerLines.value.length > 2)

function resetDefaults(): void {
  form.value = { ...PRINT_CONTENT_DEFAULTS }
}

async function save(): Promise<void> {
  if (saving.value) return
  if (!storeId.value) {
    toast.error('请先选择门店')
    return
  }
  if (headerTooManyLines.value) {
    toast.error('抬头附注最多 2 行（地址 / 电话各一行）')
    return
  }
  saving.value = true
  try {
    const payload: UpdatePrintContentSettingsInput = {
      storeId: storeId.value,
      headerNote: form.value.headerNote.trim(),
      receiptFooter: form.value.receiptFooter.trim(),
      kitchenFooter: form.value.kitchenFooter.trim(),
      receiptCopies: form.value.receiptCopies,
      kitchenCopies: form.value.kitchenCopies,
      addTicketEnabled: form.value.addTicketEnabled,
      voidTicketEnabled: form.value.voidTicketEnabled,
      precheckEnabled: form.value.precheckEnabled,
      tableTicketEnabled: form.value.tableTicketEnabled,
    }
    const saved = await printApi.saveContentSettings(payload)
    applySettings(saved)
    await queryClient.invalidateQueries({ queryKey: ['print-content-settings'] })
    toast.success('打印模板已保存，之后新建的打印任务生效')
  } catch {
    // 请求层已统一提示
  } finally {
    saving.value = false
  }
}

// ---------- 复制到其他门店（整店覆盖；以「已保存配置」为准） ----------
const copyOpen = ref(false)

/** 单店复制：把本店已保存的打印内容配置整店覆盖写到目标店（份数/开关/文案全套） */
async function copyToStore(targetStoreId: string): Promise<{ note?: string } | void> {
  if (targetStoreId === storeId.value) return { note: '目标店即当前门店，已跳过' }
  const saved = savedSnapshot.value
  await printApi.saveContentSettings({
    storeId: targetStoreId,
    headerNote: saved.headerNote,
    receiptFooter: saved.receiptFooter,
    kitchenFooter: saved.kitchenFooter,
    receiptCopies: saved.receiptCopies,
    kitchenCopies: saved.kitchenCopies,
    addTicketEnabled: saved.addTicketEnabled,
    voidTicketEnabled: saved.voidTicketEnabled,
    precheckEnabled: saved.precheckEnabled,
    tableTicketEnabled: saved.tableTicketEnabled,
  })
}

// ---------- 小票预览（32 列，按热敏机通行的中文双宽口径估算） ----------
const PREVIEW_COLS = 32
function dispWidth(text: string): number {
  let width = 0
  for (const ch of text) width += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
  return width
}
function center(text: string): string {
  const pad = Math.max(0, Math.floor((PREVIEW_COLS - dispWidth(text)) / 2))
  return `${' '.repeat(pad)}${text}`
}
function row(left: string, right: string): string {
  const rightWidth = dispWidth(right)
  let fitted = left
  while (fitted.length > 0 && dispWidth(fitted) > PREVIEW_COLS - rightWidth - 1) fitted = fitted.slice(0, -1)
  const gap = Math.max(1, PREVIEW_COLS - dispWidth(fitted) - rightWidth)
  return `${fitted}${' '.repeat(gap)}${right}`
}
const DIVIDER = '-'.repeat(PREVIEW_COLS)

const receiptPreview = computed(() => {
  const name = currentStore.value?.name ?? '门店名称'
  const lines = [center(name)]
  for (const line of headerLines.value.slice(0, 2)) lines.push(center(line))
  lines.push(center('结 账 单'), DIVIDER)
  lines.push(row('单号', 'SO-20261223-001'), row('桌台', 'A08'), row('收银', '张三'))
  lines.push(DIVIDER)
  lines.push(row('x1 宫保鸡丁', '¥38.00'), row('x2 米饭', '¥6.00'))
  lines.push(DIVIDER)
  lines.push(row('合计', '¥44.00'))
  lines.push(DIVIDER)
  if (form.value.receiptFooter.trim()) lines.push(center(form.value.receiptFooter.trim()))
  return lines.join('\n')
})

const kitchenPreview = computed(() => {
  const lines = [center('后 厨 单'), DIVIDER, row('桌台', 'A08'), row('单号', 'SO-20261223-001'), DIVIDER]
  lines.push('x1 宫保鸡丁', 'x2 米饭（不要香菜）')
  lines.push(DIVIDER, '整单备注：少辣')
  if (form.value.kitchenFooter.trim()) lines.push(center(form.value.kitchenFooter.trim()))
  return lines.join('\n')
})
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold">打印模板</h2>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
          配置本店小票的抬头附注、页脚文案、打印份数与加菜单 / 退菜单 / 预结单 / 压桌单开关。保存后只影响之后新建的打印任务；已入队、历史与补打任务仍按原快照出纸。
        </p>
      </div>
      <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
    </div>

    <div v-if="!storeId" class="rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground">
      暂无门店，请先在「组织与门店」新建门店后再配置打印模板
    </div>
    <div v-else-if="isPending" class="rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card p-8 text-center text-sm text-destructive">
      读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
      <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
    </div>
    <div v-else class="grid gap-4 lg:grid-cols-5">
      <form class="space-y-4 rounded-lg border bg-card p-4 lg:col-span-3" @submit.prevent="save">
        <div class="flex items-center justify-between">
          <span class="text-sm font-semibold">{{ currentStore?.name ?? '本店' }} · 打印内容</span>
          <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
        </div>

        <label class="flex flex-col gap-1 text-sm">
          <span class="flex items-center justify-between font-medium">
            <span>抬头附注</span>
            <span class="text-xs font-normal" :class="headerTooManyLines ? 'text-destructive' : 'text-muted-foreground'">
              店名下方居中，最多 2 行 · {{ form.headerNote.length }}/120
            </span>
          </span>
          <textarea
            v-model="form.headerNote"
            rows="2"
            maxlength="120"
            placeholder="如：北京市朝阳区望京街 1 号（换行）订餐电话 010-12345678；留空则不打印"
            class="rounded-md border px-3 py-2 text-sm"
          />
          <span class="text-xs text-muted-foreground">用于结账单 / 退款单 / 交班单的店名下方；超过 2 行只展示前 2 行。</span>
        </label>

        <div class="grid gap-3 sm:grid-cols-2">
          <label class="flex flex-col gap-1 text-sm">
            <span class="font-medium">结账单页脚</span>
            <input
              v-model="form.receiptFooter"
              type="text"
              maxlength="120"
              placeholder="留空 = 不打印页脚"
              class="h-9 rounded-md border px-3"
            />
            <span class="text-xs text-muted-foreground">如「谢谢惠顾，欢迎再次光临」；留空不打印。</span>
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span class="font-medium">后厨单页脚</span>
            <input
              v-model="form.kitchenFooter"
              type="text"
              maxlength="120"
              placeholder="留空 = 不打印页脚"
              class="h-9 rounded-md border px-3"
            />
            <span class="text-xs text-muted-foreground">如「请尽快出餐」；留空不打印。</span>
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span class="font-medium">结账单份数</span>
            <select v-model.number="form.receiptCopies" class="h-9 rounded-md border bg-background px-2">
              <option v-for="n in copiesOptions" :key="n" :value="n">{{ n }} 份</option>
            </select>
            <span class="text-xs text-muted-foreground">收款成功时按份数各建一条任务（顾客联 + 存根联）。</span>
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span class="font-medium">后厨单份数</span>
            <select v-model.number="form.kitchenCopies" class="h-9 rounded-md border bg-background px-2">
              <option v-for="n in copiesOptions" :key="n" :value="n">{{ n }} 份</option>
            </select>
            <span class="text-xs text-muted-foreground">按门店「出单时机」落单或收款时各建一条任务。</span>
          </label>
        </div>

        <div class="space-y-2 rounded-md border bg-muted/20 p-3">
          <div class="text-sm font-medium">独立单据开关</div>
          <label class="flex items-start gap-2 text-sm">
            <input v-model="form.addTicketEnabled" type="checkbox" class="mt-0.5" />
            <span>
              <span class="font-medium">加菜单</span>
              <span class="block text-xs text-muted-foreground">
                同桌台会话的第二张及之后订单按「加菜单」模板出纸（仍走分厨路由）；关闭后仍按普通后厨单出纸，不会漏单。
              </span>
            </span>
          </label>
          <label class="flex items-start gap-2 text-sm">
            <input v-model="form.voidTicketEnabled" type="checkbox" class="mt-0.5" />
            <span>
              <span class="font-medium">退菜单</span>
              <span class="block text-xs text-muted-foreground">
                未收款订单划菜时给对应后厨档口出退菜单（菜品、数量、原因、操作人）；关闭后划菜不出纸。
              </span>
            </span>
          </label>
          <label class="flex items-start gap-2 text-sm">
            <input v-model="form.precheckEnabled" type="checkbox" class="mt-0.5" />
            <span>
              <span class="font-medium">预结单</span>
              <span class="block text-xs text-muted-foreground">
                收银台对未收款订单手动打印对账单（明细 + 应收合计，不收款、不开钱箱）；关闭后收银台无法打印。
              </span>
            </span>
          </label>
          <label class="flex items-start gap-2 text-sm">
            <input v-model="form.tableTicketEnabled" type="checkbox" class="mt-0.5" />
            <span>
              <span class="font-medium">压桌单</span>
              <span class="block text-xs text-muted-foreground">
                堂食落单时给桌台 / 前厅打印菜品核对单（前台小票机，不显示金额）；关闭后落单不出压桌单。
              </span>
            </span>
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-2 border-t pt-3">
          <button
            type="submit"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="saving || !dirty"
          >
            {{ saving ? '保存中…' : dirty ? '保存模板' : '已保存' }}
          </button>
          <button
            type="button"
            class="h-9 rounded-md border px-3 text-sm hover:bg-muted"
            :disabled="saving"
            @click="resetDefaults"
          >
            恢复默认值
          </button>
          <button
            type="button"
            class="h-9 rounded-md border px-3 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="saving || dirty || storeList.length < 2"
            :title="
              dirty
                ? '请先保存本店配置，再复制到其他门店'
                : storeList.length < 2
                  ? '当前账号数据范围内只有一家门店'
                  : '把本店已保存的打印模板整店覆盖复制到其他门店'
            "
            @click="copyOpen = true"
          >
            复制到其他门店
          </button>
          <span v-if="dirty" class="text-xs text-amber-600">有未保存的修改</span>
          <span v-else class="text-xs text-muted-foreground">
            {{ storeList.length < 2 ? '当前显示的是已保存配置' : '当前显示的是已保存配置，可复制到其他门店' }}
          </span>
        </div>
      </form>

      <div class="space-y-4 lg:col-span-2">
        <div class="rounded-lg border bg-card p-4">
          <div class="mb-2 flex items-center justify-between text-xs text-muted-foreground">
            <span class="font-medium text-foreground">结账单预览</span>
            <span>将打印 {{ form.receiptCopies }} 份</span>
          </div>
          <pre class="overflow-x-auto rounded bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">{{ receiptPreview }}</pre>
        </div>
        <div class="rounded-lg border bg-card p-4">
          <div class="mb-2 flex items-center justify-between text-xs text-muted-foreground">
            <span class="font-medium text-foreground">后厨单预览</span>
            <span>将打印 {{ form.kitchenCopies }} 份</span>
          </div>
          <pre class="overflow-x-auto rounded bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">{{ kitchenPreview }}</pre>
        </div>
        <p class="text-xs text-muted-foreground">
          预览为 80mm（32 个中文字符位）示意；实际纸宽、机型与编码在收银台「设置 → 本机硬件 → 打印机绑定」按本机配置。
        </p>
      </div>
    </div>
    <PrintCopyDialog
      v-model:open="copyOpen"
      :source-store-id="storeId"
      :store-list="storeList"
      title="复制打印模板到其他门店"
      description="把本店已保存的抬头附注 / 页脚 / 份数 / 独立单据开关整店覆盖到选中门店；之后新建的打印任务按新配置出纸，历史任务不变。"
      :copy="copyToStore"
      @done="queryClient.invalidateQueries({ queryKey: ['print-content-settings'] })"
    />
  </section>
</template>