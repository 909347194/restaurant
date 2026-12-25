<script setup lang="ts">
/**
 * 打印配置「复制到其他门店」弹窗（打印模板 / 分厨路由共用）。
 *
 * 为什么逐店 PUT 而不是批量接口：后端 `/print/settings`、`/print/routing` 都是「整店覆盖」语义，
 * 逐店调用天然复用同一套校验与审计，单店失败也不影响其他店；弹窗负责选店 + 顺序执行 + 逐店回执。
 *
 * 约定：
 * - 只列当前账号数据范围内的其他门店（storeList 已由后端 resolveStoreScope 收口）；
 * - 复制以「本店已保存的配置」为准（未保存修改不复制，父页面负责禁用入口并提示）；
 * - 逐店结果分「成功 / 部分成功（跳过 N 条规则）/ 失败（原因）」，失败不阻断后续门店；
 * - 回执与汇总文案由 `copy-plan.ts` 的纯函数产出，这里只负责渲染与执行顺序；
 * - 用 reka-ui Dialog（与 ConfirmDialog 一致）：焦点陷阱、ESC、aria 由组件库保证；
 *   执行中拒绝关闭，避免「以为取消了、其实已经写了一半门店」。
 */
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import {
  copyErrorToRow,
  copyOutcomeToRow,
  summarizeCopyRows,
  type CopyOutcome,
  type CopyRowState,
} from '../copy-plan'

type CopyFn = (targetStoreId: string) => Promise<CopyOutcome | void>

const props = defineProps<{
  open: boolean
  /** 来源店（当前作业门店）：不出现在勾选列表里 */
  sourceStoreId: string
  /** 可复制到的门店（当前账号数据范围内） */
  storeList: readonly { id: string; name: string }[]
  title: string
  description: string
  /** 单店复制执行器：父页面提供（内容配置 / 分厨路由各一套） */
  copy: CopyFn
}>()
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>()

interface ResultRow {
  state: CopyRowState
  message: string
}

const selected = ref<string[]>([])
const running = ref(false)
const results = ref<Record<string, ResultRow>>({})

const candidates = computed(() => props.storeList.filter((s) => s.id !== props.sourceStoreId))
const allSelected = computed(
  () => candidates.value.length > 0 && selected.value.length === candidates.value.length,
)
const selectedCount = computed(() => selected.value.length)

function reset(): void {
  selected.value = []
  results.value = {}
}

watch(
  () => props.open,
  (open) => {
    if (open) reset()
  },
)

function onOpenChange(value: boolean): void {
  if (running.value) return
  emit('update:open', value)
}

function toggle(id: string): void {
  if (running.value) return
  selected.value = selected.value.includes(id)
    ? selected.value.filter((item) => item !== id)
    : [...selected.value, id]
}

function toggleAll(): void {
  if (running.value) return
  selected.value = allSelected.value ? [] : candidates.value.map((s) => s.id)
}

async function run(): Promise<void> {
  if (running.value || selected.value.length === 0) return
  running.value = true
  // 顺序执行：每家店都是一次整店覆盖写，串行便于逐店回执与失败定位（门店数量很少）
  for (const storeId of selected.value) {
    results.value = { ...results.value, [storeId]: { state: 'running', message: '写入中…' } }
    try {
      results.value = { ...results.value, [storeId]: copyOutcomeToRow(await props.copy(storeId)) }
    } catch (err) {
      results.value = { ...results.value, [storeId]: copyErrorToRow(err) }
    }
  }
  running.value = false

  const summary = summarizeCopyRows(Object.values(results.value))
  if (summary?.tone === 'success') toast.success(summary.message)
  else if (summary?.tone === 'warning') toast.warning(summary.message)
  else if (summary) toast.error(summary.message)
  emit('done')
}

function stateClass(state: CopyRowState): string {
  if (state === 'ok') return 'bg-emerald-50 text-emerald-700'
  if (state === 'partial') return 'bg-amber-50 text-amber-700'
  if (state === 'fail') return 'bg-red-50 text-red-700'
  if (state === 'running') return 'bg-sky-50 text-sky-700'
  return 'bg-muted text-muted-foreground'
}
function stateLabel(state: CopyRowState): string {
  if (state === 'ok') return '成功'
  if (state === 'partial') return '部分'
  if (state === 'fail') return '失败'
  if (state === 'running') return '写入中'
  return '待复制'
}
</script>

<template>
  <DialogRoot :open="props.open" @update:open="onOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-black/40" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-50 flex max-h-[80vh] w-[min(94vw,540px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border bg-card p-6 shadow-lg focus:outline-none"
      >
        <DialogTitle class="mb-2 text-lg font-semibold">{{ props.title }}</DialogTitle>
        <DialogDescription class="mb-4 text-xs text-muted-foreground">
          {{ props.description }}
        </DialogDescription>

        <div class="mb-2 flex items-center justify-between text-sm">
          <span class="font-medium">选择目标门店（{{ selectedCount }}/{{ candidates.length }}）</span>
          <button
            type="button"
            class="text-xs text-primary hover:underline disabled:opacity-50"
            :disabled="running"
            @click="toggleAll"
          >
            {{ allSelected ? '清空' : '全选' }}
          </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto rounded-md border">
          <p v-if="candidates.length === 0" class="p-6 text-center text-sm text-muted-foreground">
            当前账号数据范围内没有其他门店可复制
          </p>
          <ul v-else class="divide-y">
            <li
              v-for="store in candidates"
              :key="store.id"
              class="flex items-start gap-2 px-3 py-2 text-sm"
            >
              <input
                :id="`copy-store-${store.id}`"
                type="checkbox"
                class="mt-0.5"
                :checked="selected.includes(store.id)"
                :disabled="running"
                @change="toggle(store.id)"
              />
              <div class="min-w-0 flex-1">
                <label :for="`copy-store-${store.id}`" class="block cursor-pointer truncate">
                  {{ store.name }}
                </label>
                <div
                  v-if="results[store.id]"
                  class="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"
                >
                  <span
                    class="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5"
                    :class="stateClass(results[store.id]!.state)"
                  >
                    {{ stateLabel(results[store.id]!.state) }}
                  </span>
                  <span class="break-all">{{ results[store.id]!.message }}</span>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <p class="mt-3 text-xs text-muted-foreground">
          按「整店覆盖」写入：目标店原有配置会被本店当前配置替换（不是合并）；逐店独立提交，单店失败不影响其他门店。
        </p>

        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            class="h-9 rounded-md border px-4 text-sm disabled:opacity-50"
            :disabled="running"
            @click="emit('update:open', false)"
          >
            {{ Object.keys(results).length > 0 ? '关闭' : '取消' }}
          </button>
          <button
            type="button"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="running || selectedCount === 0"
            @click="run"
          >
            {{ running ? '复制中…' : `复制到 ${selectedCount || ''} 家门店` }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
