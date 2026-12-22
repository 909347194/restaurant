<script setup lang="ts">
/**
 * 店长工作台 · 打印任务（本店）：列表 + 状态筛选 + 详情时间线 + 异常确认 + 补打。
 *
 * 打印机卡纸/没出单时人就在旁边：当场看任务、确认异常、补打。
 * 不提供云端打印设备配置（留 web「打印设备」页）；本机物理绑定留收银台设置页。
 * 只看本店任务：storeId 由宿主注入（设备身份门店），查询参数锁死不允许用户改。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@restaurant/ui'
import {
  PRINT_BIZ_TYPE_LABELS,
  PRINT_SCOPE_NOTE,
  PRINT_TASK_STATUS,
  PRINT_TASK_STATUS_LABELS,
  type ListPrintTasksQuery,
  type PrintTask,
  type PrintTaskStatus,
} from '@restaurant/shared'
import type { HttpClient } from '@/api/http'
import { formatDateTime } from '@/shared/utils/date'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'
import ErrorState from '@/shared/feedback/ErrorState.vue'
import { createPrintApi } from '@/modules/print/api/print.api'

const props = defineProps<{
  storeId: string
  apiClient: HttpClient
}>()

const api = createPrintApi(props.apiClient)
const queryClient = useQueryClient()

const filterStatus = ref<PrintTaskStatus | ''>('')
const page = ref(1)
const params = computed<Partial<ListPrintTasksQuery>>(() => ({
  page: page.value,
  pageSize: 20,
  storeId: props.storeId,
  status: filterStatus.value || undefined,
}))

const { data, isPending, isFetching, isError, refetch } = useQuery({
  queryKey: computed(() => ['manager-print-tasks', props.storeId, params.value]),
  queryFn: () => api.tasks(params.value),
  enabled: computed(() => !!props.storeId),
})
const rows = computed<PrintTask[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function statusVariant(status: PrintTaskStatus): string {
  switch (status) {
    case PRINT_TASK_STATUS.PRINTED:
      return 'border-green-500/40 bg-green-500/10 text-green-700'
    case PRINT_TASK_STATUS.UNKNOWN:
      return 'border-amber-500/40 bg-amber-500/10 text-amber-700'
    case PRINT_TASK_STATUS.FAILED:
      return 'border-destructive/40 bg-destructive/10 text-destructive'
    case PRINT_TASK_STATUS.SENT:
      return 'border-blue-500/40 bg-blue-500/10 text-blue-700'
    default:
      return 'border'
  }
}

/** 刷新：顺带触发一次超时扫描（SENT 无回执 → UNKNOWN），扫描结果由后端幂等处理 */
const scanning = ref(false)
async function refresh(): Promise<void> {
  scanning.value = true
  try {
    const scanned = await api.scanTimeout()
    if (scanned.changedCount > 0) {
      await queryClient.invalidateQueries({ queryKey: ['manager-print-tasks', props.storeId] })
      toast.info(`已扫描到 ${scanned.changedCount} 条超时任务，状态转为结果未知`)
    } else {
      await refetch()
    }
  } catch {
    // 扫描失败不阻塞刷新；请求层已统一提示
    await refetch()
  } finally {
    scanning.value = false
  }
}

// ---------- 详情时间线 ----------
const detailOpen = ref(false)
const detailTask = ref<PrintTask | null>(null)
const {
  data: detailData,
  isPending: detailPending,
  isError: detailError,
  refetch: refetchDetail,
} = useQuery({
  queryKey: computed(() => ['manager-print-task', detailTask.value?.id]),
  queryFn: () => (detailTask.value ? api.task(detailTask.value.id) : Promise.resolve(null)),
  enabled: computed(() => detailOpen.value && !!detailTask.value),
})
const detailEvents = computed(() => detailData.value?.events ?? [])

async function openDetail(row: PrintTask): Promise<void> {
  detailTask.value = row
  detailOpen.value = true
  await refetchDetail()
}

// ---------- 异常确认（人工确认结果未知任务） ----------
const resolveOpen = ref(false)
const resolveTarget = ref<PrintTask | null>(null)
const resolveDecision = ref<'PRINTED' | 'FAILED'>('PRINTED')
const resolveNote = ref('')
const resolving = ref(false)
function openResolve(row: PrintTask): void {
  resolveTarget.value = row
  resolveDecision.value = 'PRINTED'
  resolveNote.value = ''
  resolveOpen.value = true
}
async function submitResolve(): Promise<void> {
  const target = resolveTarget.value
  if (!target) return
  if (!resolveNote.value.trim()) {
    toast.error('请填写确认说明')
    return
  }
  resolving.value = true
  try {
    await api.resolve(target.id, {
      decision: resolveDecision.value,
      note: resolveNote.value.trim(),
    })
    toast.success('已记录确认结果')
    resolveOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['manager-print-tasks', props.storeId] })
    if (detailOpen.value) await refetchDetail()
  } catch {
    // 请求层统一 toast，这里只吞掉避免 unhandled rejection
  } finally {
    resolving.value = false
  }
}

// ---------- 补打（生成新任务并下发到门店） ----------
const reprintOpen = ref(false)
const reprintTarget = ref<PrintTask | null>(null)
const reprintNote = ref('')
const reprinting = ref(false)
function openReprint(row: PrintTask): void {
  reprintTarget.value = row
  reprintNote.value = ''
  reprintOpen.value = true
}
async function submitReprint(): Promise<void> {
  const target = reprintTarget.value
  if (!target) return
  reprinting.value = true
  try {
    await api.reprint(target.id, { note: reprintNote.value.trim() || undefined })
    toast.success('补打任务已创建，将下发到门店')
    reprintOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['manager-print-tasks', props.storeId] })
  } catch {
    // 请求层统一 toast，这里只吞掉避免 unhandled rejection
  } finally {
    reprinting.value = false
  }
}

/** 结果未知才可人工确认；结果未知或失败才可补打（已出纸不可重复补打） */
function canResolve(row: PrintTask): boolean {
  return row.status === PRINT_TASK_STATUS.UNKNOWN
}
function canReprint(row: PrintTask): boolean {
  return (
    row.status === PRINT_TASK_STATUS.UNKNOWN || row.status === PRINT_TASK_STATUS.FAILED
  )
}

function onFilterChange(): void {
  page.value = 1
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">打印任务</h2>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">{{ PRINT_SCOPE_NOTE }}</p>
      </div>
      <button
        class="h-10 shrink-0 rounded-lg border px-3 text-sm disabled:opacity-40"
        :disabled="scanning || isFetching"
        @click="refresh"
      >
        {{ scanning ? '扫描中…' : '刷新' }}
      </button>
    </div>

    <!-- 筛选 -->
    <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">状态</span>
        <select
          v-model="filterStatus"
          class="h-10 rounded-lg border bg-background px-2 text-sm"
          aria-label="任务状态"
          @change="onFilterChange"
        >
          <option value="">全部状态</option>
          <option v-for="(label, value) in PRINT_TASK_STATUS_LABELS" :key="value" :value="value">
            {{ label }}
          </option>
        </select>
      </label>
      <span class="text-xs text-muted-foreground">本店任务 · 共 {{ total }} 条</span>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <!-- 任务列表 -->
    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">任务号</th>
            <th class="px-3 py-2 font-medium">业务单据</th>
            <th class="px-3 py-2 font-medium">打印机</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">创建时间</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="6" class="px-3 py-8">
              <ErrorState message="打印任务加载失败" hint="请检查网络后重试" @retry="() => refetch()" />
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无打印任务</td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ row.taskNo }}</td>
            <td class="px-3 py-2">
              <span>{{ PRINT_BIZ_TYPE_LABELS[row.bizType] ?? row.bizType }}</span>
              <span class="ml-1 font-mono text-xs text-muted-foreground">{{ row.bizNo }}</span>
            </td>
            <td class="px-3 py-2 text-xs">{{ row.printerName ?? '—' }}</td>
            <td class="px-3 py-2">
              <span class="inline-flex rounded border px-2 py-0.5 text-xs" :class="statusVariant(row.status)">
                {{ PRINT_TASK_STATUS_LABELS[row.status] ?? row.status }}
              </span>
              <span v-if="row.attempt > 1" class="ml-1 text-xs text-muted-foreground">
                第{{ row.attempt }}次
              </span>
            </td>
            <td class="px-3 py-2 text-xs">{{ formatDateTime(row.createdAt) }}</td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1">
                <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="openDetail(row)">详情</button>
                <button
                  v-if="canResolve(row)"
                  class="h-10 rounded-lg border px-3 text-sm hover:bg-muted"
                  @click="openResolve(row)"
                >异常确认</button>
                <button
                  v-if="canReprint(row)"
                  class="h-10 rounded-lg border px-3 text-sm hover:bg-muted"
                  @click="openReprint(row)"
                >补打</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
      <div class="flex gap-2">
        <button class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">
          上一页
        </button>
        <button
          class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40"
          :disabled="page * 20 >= total"
          @click="page += 1"
        >下一页</button>
      </div>
    </div>

    <!-- 详情时间线 -->
    <Dialog v-model:open="detailOpen">
      <DialogContent class="flex max-h-[80vh] w-[640px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <template v-if="detailTask">
          <DialogHeader class="border-b px-6 py-4">
            <DialogTitle>任务详情 · {{ detailTask.taskNo }}</DialogTitle>
            <DialogDescription>
              {{ PRINT_BIZ_TYPE_LABELS[detailTask.bizType] ?? detailTask.bizType }}
              {{ detailTask.bizNo }} · 模板 {{ detailTask.templateId }}
            </DialogDescription>
          </DialogHeader>
          <div class="flex-1 overflow-y-auto px-6 py-5">
            <p class="mb-2 text-xs font-medium text-muted-foreground">状态流转</p>
            <div v-if="detailPending" class="py-4 text-center text-sm text-muted-foreground">加载中…</div>
            <ErrorState
              v-else-if="detailError"
              message="任务详情加载失败"
              card
              @retry="() => refetchDetail()"
            />
            <ol v-else class="space-y-3 border-l pl-4">
              <li v-for="e in detailEvents" :key="e.id" class="relative text-sm">
                <span class="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary"></span>
                <div class="flex items-center gap-2">
                  <span class="font-medium">
                    {{ PRINT_TASK_STATUS_LABELS[e.toStatus] ?? e.toStatus }}
                  </span>
                  <span class="text-xs text-muted-foreground">{{ formatDateTime(e.createdAt) }}</span>
                </div>
                <p v-if="e.reason" class="text-xs text-muted-foreground">{{ e.reason }}</p>
                <p v-if="e.actor" class="text-xs text-muted-foreground">操作：{{ e.actor }}</p>
              </li>
            </ol>
          </div>
          <DialogFooter
            v-if="canResolve(detailTask) || canReprint(detailTask)"
            class="border-t px-6 py-4"
          >
            <button
              v-if="canResolve(detailTask)"
              class="h-10 rounded-lg border px-4 text-sm"
              @click="openResolve(detailTask)"
            >异常确认</button>
            <button
              v-if="canReprint(detailTask)"
              class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground"
              @click="openReprint(detailTask)"
            >补打</button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>

    <!-- 异常确认：核对实际出纸情况后确认 -->
    <Dialog :open="resolveOpen && !!resolveTarget" @update:open="resolveOpen = $event">
      <DialogContent class="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>异常确认 · {{ resolveTarget?.taskNo ?? '' }}</DialogTitle>
          <DialogDescription>
            该任务处于「结果未知」，请核对门店实际出纸情况后确认。确认不会自动补打。
          </DialogDescription>
        </DialogHeader>
        <form class="space-y-4" @submit.prevent="submitResolve">
          <label class="flex flex-col gap-1 text-sm">
            <span>实际情况</span>
            <select v-model="resolveDecision" class="h-10 rounded-lg border bg-background px-2">
              <option value="PRINTED">已确认出纸（关闭任务）</option>
              <option value="FAILED">确认未出纸（转失败待补打）</option>
            </select>
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>确认说明（必填，审计留痕）</span>
            <input
              v-model="resolveNote"
              class="h-10 rounded-lg border px-3"
              placeholder="如：顾客确认小票已出 / 打印机缺纸未出"
            />
          </label>
          <DialogFooter>
            <button type="button" class="h-10 rounded-lg border px-4 text-sm" @click="resolveOpen = false">
              取消
            </button>
            <button
              type="submit"
              class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40"
              :disabled="resolving || !resolveNote.trim()"
            >提交确认</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- 补打：生成新任务（新任务号、次数 +1）并下发到门店 -->
    <ConfirmDialog
      v-model:open="reprintOpen"
      :title="`补打 · ${reprintTarget?.taskNo ?? ''}`"
      description="将生成一条新任务（新任务号、次数 +1）并下发到门店，原任务保留审计链。请勿对已出纸的单据重复补打。"
      confirm-text="确认补打"
      :loading="reprinting"
      @confirm="submitReprint"
    >
      <label class="mt-3 flex flex-col gap-1 text-sm">
        <span>补打说明（可选）</span>
        <input
          v-model="reprintNote"
          class="h-10 rounded-lg border px-3"
          placeholder="如：顾客联撕坏，补打一张"
        />
      </label>
    </ConfirmDialog>
  </section>
</template>
