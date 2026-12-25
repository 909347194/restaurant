<script setup lang="ts">
/**
 * 打印任务管理（店外管理端）：查看任务、状态筛选、详情时间线、
 * 对「结果未知」任务做人工确认（已打印/未打印）与补打审批。
 * 管理端不直连门店硬件：补打经 API 落库后由云端 Socket.IO 下发到桌面端。
 */
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PAGE_ACCESS_PERMISSION,
  PRINT_BIZ_TYPE_LABELS,
  PRINT_SCOPE_NOTE,
  PRINT_TASK_STATUS,
  PRINT_TASK_STATUS_LABELS,
  type ListPrintTasksQuery,
  type PrintTask,
  type PrintTaskStatus,
} from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '@/modules/store/store-context'
import { printApi } from '../api/print.api'
import WriteSourceBadge from '@/shared/feedback/WriteSourceBadge.vue'
import { formatBeijingDateTime } from '@/shared/utils/date'
import { initialStatus } from '@/shared/utils/route-status'

const queryClient = useQueryClient()
const auth = useAuthStore()
/** 打印管理按功能权限码判定（print:manage，与后端 requirePermission 同源，账号例外生效） */
const canManage = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.printManagement))

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const route = useRoute()
/** 初始状态可由 URL `?status=` 带入（工作台待办中心直达筛选后的列表） */
const filterStatus = ref<PrintTaskStatus | ''>(
  initialStatus(route.query.status, Object.values(PRINT_TASK_STATUS)),
)
const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed<Partial<ListPrintTasksQuery>>(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  status: filterStatus.value || undefined,
}))

const { data, isPending, isError, error, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['print-tasks', params.value]),
  queryFn: () => printApi.tasks(params.value),
  refetchInterval: 15_000,
})
const rows = computed<PrintTask[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function statusVariant(status: PrintTaskStatus): string {
  switch (status) {
    case PRINT_TASK_STATUS.PRINTED: return 'border-green-500/40 bg-green-500/10 text-green-700'
    case PRINT_TASK_STATUS.UNKNOWN: return 'border-amber-500/40 bg-amber-500/10 text-amber-700'
    case PRINT_TASK_STATUS.FAILED: return 'border-destructive/40 bg-destructive/10 text-destructive'
    case PRINT_TASK_STATUS.SENT: return 'border-blue-500/40 bg-blue-500/10 text-blue-700'
    default: return 'border px-2 py-0.5'
  }
}

function formatTime(value: string | null): string {
  return formatBeijingDateTime(value)
}

// ---------- 详情时间线 ----------
const detailOpen = ref(false)
const detailTask = ref<PrintTask | null>(null)
const { data: detailData, isPending: detailPending, refetch: refetchDetail } = useQuery({
  queryKey: computed(() => ['print-task', detailTask.value?.id]),
  queryFn: () =>
    detailTask.value ? printApi.task(detailTask.value.id) : Promise.resolve(null),
  enabled: computed(() => detailOpen.value && !!detailTask.value),
})
const detailEvents = computed(() => detailData.value?.events ?? [])

async function openDetail(row: PrintTask): Promise<void> {
  detailTask.value = row
  detailOpen.value = true
  await refetchDetail()
}

// ---------- 人工确认 ----------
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
    await printApi.resolve(target.id, { decision: resolveDecision.value, note: resolveNote.value.trim() })
    toast.success('已记录确认结果')
    resolveOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['print-tasks'] })
    if (detailOpen.value) await refetchDetail()
  } catch {
    // 请求层统一 toast，这里只吞掉避免 unhandled rejection
  } finally {
    resolving.value = false
  }
}

// ---------- 补打审批 ----------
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
    await printApi.reprint(target.id, { note: reprintNote.value.trim() || undefined })
    toast.success('补打任务已创建，将下发到门店')
    reprintOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['print-tasks'] })
  } catch {
    // 请求层统一 toast，这里只吞掉避免 unhandled rejection
  } finally {
    reprinting.value = false
  }
}

function canResolve(row: PrintTask): boolean {
  return canManage.value && row.status === PRINT_TASK_STATUS.UNKNOWN
}
function canReprint(row: PrintTask): boolean {
  return canManage.value &&
    (row.status === PRINT_TASK_STATUS.UNKNOWN || row.status === PRINT_TASK_STATUS.FAILED)
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">打印任务</h2>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">{{ PRINT_SCOPE_NOTE }}</p>
      </div>
    </div>

    <!-- 筛选 -->
    <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option value="">全部门店</option>
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">状态</span>
        <select v-model="filterStatus" class="h-9 rounded-md border bg-background px-2 text-sm" @change="page = 1">
          <option value="">全部状态</option>
          <option v-for="(label, value) in PRINT_TASK_STATUS_LABELS" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <!-- 任务列表 -->
    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">任务号</th>
            <th class="px-3 py-2 font-medium">门店 / 打印机</th>
            <th class="px-3 py-2 font-medium">业务单据</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">重试</th>
            <th class="px-3 py-2 font-medium">创建时间</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError">
            <td colspan="7" class="px-3 py-8 text-center text-destructive">
              读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
              <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无打印任务</td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ row.taskNo }}</td>
            <td class="px-3 py-2">
              <span>{{ row.storeName ?? '—' }}</span>
              <span class="ml-1 text-xs text-muted-foreground">/ {{ row.printerName ?? '—' }}</span>
            </td>
            <td class="px-3 py-2">
              <span>{{ PRINT_BIZ_TYPE_LABELS[row.bizType] ?? row.bizType }}</span>
              <span class="ml-1 font-mono text-xs text-muted-foreground">{{ row.bizNo }}</span>
            </td>
            <td class="px-3 py-2">
              <span class="inline-flex rounded border px-2 py-0.5 text-xs" :class="statusVariant(row.status)">
                {{ PRINT_TASK_STATUS_LABELS[row.status] ?? row.status }}
              </span>
              <span v-if="row.attempt > 1" class="ml-1 text-xs text-muted-foreground">第{{ row.attempt }}次</span>
            </td>
            <td class="px-3 py-2">{{ row.retryCount }}</td>
            <td class="px-3 py-2 text-xs">{{ formatTime(row.createdAt) }}</td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1">
                <button class="rounded border px-2 py-1 text-xs" @click="openDetail(row)">详情</button>
                <button v-if="canResolve(row)" class="rounded border px-2 py-1 text-xs" @click="openResolve(row)">确认</button>
                <button v-if="canReprint(row)" class="rounded border px-2 py-1 text-xs" @click="openReprint(row)">补打</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span>共 {{ total }} 条</span>
      <div class="flex gap-2">
        <button class="rounded border px-3 py-1" :disabled="page <= 1" @click="page -= 1">上一页</button>
        <button class="rounded border px-3 py-1" :disabled="page * 20 >= total" @click="page += 1">下一页</button>
      </div>
    </div>

    <!-- 详情时间线 -->
    <div v-if="detailOpen && detailTask" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[80vh] w-[640px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <div class="mb-4 flex items-start justify-between">
          <div>
            <h3 class="text-base font-semibold">任务详情 · {{ detailTask.taskNo }}</h3>
            <p class="mt-1 text-xs text-muted-foreground">
              {{ PRINT_BIZ_TYPE_LABELS[detailTask.bizType] ?? detailTask.bizType }} {{ detailTask.bizNo }}
              · 模板 {{ detailTask.templateId }}
            </p>
          </div>
          <button class="rounded border px-2 py-1 text-sm" @click="detailOpen = false">关闭</button>
        </div>
        <div class="flex-1 overflow-y-auto">
          <p class="mb-2 text-xs font-medium text-muted-foreground">状态流转</p>
          <div v-if="detailPending" class="py-4 text-center text-sm text-muted-foreground">加载中…</div>
          <ol v-else class="space-y-3 border-l pl-4">
            <li v-for="e in detailEvents" :key="e.id" class="relative text-sm">
              <span class="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary"></span>
              <div class="flex items-center gap-2">
                <span class="font-medium">{{ PRINT_TASK_STATUS_LABELS[e.toStatus] ?? e.toStatus }}</span>
                <span class="text-xs text-muted-foreground">{{ formatTime(e.createdAt) }}</span>
              </div>
              <p v-if="e.reason" class="text-xs text-muted-foreground">{{ e.reason }}</p>
              <p v-if="e.actor || e.source" class="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span v-if="e.actor">操作：{{ e.actor }}</span>
                <WriteSourceBadge :source="e.source" />
              </p>
            </li>
          </ol>
        </div>
        <div v-if="canResolve(detailTask) || canReprint(detailTask)" class="mt-4 flex justify-end gap-2 border-t pt-4">
          <button v-if="canResolve(detailTask)" class="h-9 rounded-md border px-4 text-sm" @click="openResolve(detailTask)">人工确认</button>
          <button v-if="canReprint(detailTask)" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openReprint(detailTask)">补打</button>
        </div>
      </div>
    </div>

    <!-- 人工确认 -->
    <div v-if="resolveOpen && resolveTarget" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitResolve">
        <h3 class="mb-1 text-base font-semibold">人工确认 · {{ resolveTarget.taskNo }}</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          该任务处于「结果未知」，请核对门店实际出纸情况后确认。确认不会自动补打。
        </p>
        <label class="flex flex-col gap-1 text-sm">
          <span>实际情况</span>
          <select v-model="resolveDecision" class="h-9 rounded-md border bg-background px-2">
            <option value="PRINTED">已确认出纸（关闭任务）</option>
            <option value="FAILED">确认未出纸（转失败待补打）</option>
          </select>
        </label>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>确认说明（必填，审计留痕）</span>
          <input v-model="resolveNote" class="h-9 rounded-md border px-3" placeholder="如：店员确认小票已出 / 打印机缺纸未出" />
        </label>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="resolveOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="resolving">提交确认</button>
        </div>
      </form>
    </div>

    <!-- 补打审批 -->
    <div v-if="reprintOpen && reprintTarget" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitReprint">
        <h3 class="mb-1 text-base font-semibold">补打 · {{ reprintTarget.taskNo }}</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          将生成一条新任务（新任务号、次数 +1）并下发到门店，原任务保留审计链。请勿对已出纸的单据重复补打。
        </p>
        <label class="flex flex-col gap-1 text-sm">
          <span>补打说明（可选）</span>
          <input v-model="reprintNote" class="h-9 rounded-md border px-3" placeholder="如：顾客联撕坏，补打一张" />
        </label>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="reprintOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="reprinting">确认补打</button>
        </div>
      </form>
    </div>
  </section>
</template>
