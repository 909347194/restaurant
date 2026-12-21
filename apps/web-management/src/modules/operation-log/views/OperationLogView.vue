<script setup lang="ts">
/**
 * 操作日志（审计留痕查询，只读）：
 * 只登记关键动作——改价、免单、取消订单、沽清/售罄与权限配置变更；
 * 数据范围由服务端按门店归属过滤（超管/财务跨店，门店职能线仅本店，总部级日志仅跨店视角可见）。
 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import {
  ANNOUNCEMENT_SCOPE_LABELS,
  OPERATION_LOG_ACTION_LABELS,
  OPERATION_LOG_ACTION_TYPES,
  OPERATION_LOG_SCOPE_NOTE,
  OPERATION_LOG_TARGET_LABELS,
  WRITE_SOURCE_LABELS,
  WRITE_SOURCES,
  type OperationLog,
  type OperationLogActionType,
  type WriteSource,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import { operationLogApi } from '../api/operation-log.api'

/** 经营统计口径：默认按数据范围「全部门店」汇总（不跟随顶栏「当前门店」的作业上下文），
 * 本页下拉只做临时下钻；单店账号无需选择，选择器隐藏。 */
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => (stores.value ?? []) as Array<{ id: string; name: string }>)
const isCrossStore = computed(() => storeList.value.length > 1)
const storeName = (id: string | null): string =>
  id ? (storeList.value.find((s) => s.id === id)?.name ?? '—') : '总部'

const filterStoreId = ref('')
const filterAction = ref<'' | OperationLogActionType>('')
/** 来源端筛选：追查「这次改动/这笔操作来自哪一端」（网页 / 收银台桌面端 / 员工 App / 系统自动） */
const filterSource = ref<'' | WriteSource>('')
const filterFrom = ref('')
const filterTo = ref('')
const page = ref(1)
const pageSize = 20

const params = computed(() => ({
  page: page.value,
  pageSize,
  storeId: filterStoreId.value || undefined,
  action: filterAction.value || undefined,
  source: filterSource.value || undefined,
  from: filterFrom.value || undefined,
  to: filterTo.value || undefined,
}))

const { data, isPending, isFetching, isError, error } = useQuery({
  queryKey: computed(() => ['operation-logs', params.value]),
  queryFn: () => operationLogApi.list(params.value),
  refetchInterval: 30_000,
})
const rows = computed<OperationLog[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN')
}

/** 把 before/after JSON 文本按 action 语义转成可读文案（未知结构原样展示）。 */
function describeChange(log: OperationLog): string {
  const before = log.before ? (JSON.parse(log.before) as Record<string, unknown>) : null
  const after = log.after ? (JSON.parse(log.after) as Record<string, unknown>) : null
  if (log.action === 'PRICE_CHANGE') {
    return `售价 ¥${Number(before?.price ?? 0).toFixed(2)} → ¥${Number(after?.price ?? 0).toFixed(2)}`
  }
  if (log.action === 'ITEM_STATUS_CHANGE') {
    const label = (v: unknown) =>
      v === 'ON_SALE' ? '在售' : v === 'OFF_SALE' ? '下架' : v === 'SOLD_OUT' ? '售罄' : String(v ?? '—')
    return `${label(before?.status)} → ${label(after?.status)}`
  }
  if (log.action === 'ORDER_CANCEL') {
    return `订单状态 ${String(before?.status ?? '—')} → 已取消`
  }
  if (log.action === 'COMP') {
    return `免单 ¥${Number(after?.discountAmount ?? 0).toFixed(2)}（原单 ¥${Number(before?.totalAmount ?? 0).toFixed(2)}）`
  }
  if (log.action === 'ANNOUNCEMENT_PUBLISH' || log.action === 'ANNOUNCEMENT_REVOKE') {
    return describeAnnouncementChange(log.action, after)
  }
  return log.after ?? '—'
}

/** 公告日志：范围（全部门店 / 指定门店并按门店表映射名称，>3 家折叠）+ 署名快照（+ 撤回人） */
function describeAnnouncementChange(
  action: OperationLogActionType,
  after: Record<string, unknown> | null,
): string {
  const scopeType = after?.scopeType
  let scope: string
  if (scopeType === 'ALL') {
    scope = ANNOUNCEMENT_SCOPE_LABELS.ALL
  } else {
    const ids = Array.isArray(after?.storeIds)
      ? (after.storeIds as unknown[]).filter((id): id is string => typeof id === 'string')
      : []
    const names = ids.map((id) => storeList.value.find((s) => s.id === id)?.name ?? '未知门店')
    const shown =
      names.length > 3 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 家` : names.join('、')
    scope = `${ANNOUNCEMENT_SCOPE_LABELS.STORES}：${shown || '—'}`
  }
  const parts = [`范围 ${scope}`]
  const signature = [after?.createdByName, after?.createdByTitle]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' · ')
  if (signature) parts.push(`署名 ${signature}`)
  if (action === 'ANNOUNCEMENT_REVOKE') {
    const revokedBy = typeof after?.revokedByName === 'string' ? after.revokedByName : ''
    const revokedAt = typeof after?.revokedAt === 'string' ? formatTime(after.revokedAt) : ''
    if (revokedBy) parts.push(`撤回人 ${revokedBy}${revokedAt ? `（${revokedAt}）` : ''}`)
  }
  return parts.join(' ｜ ')
}

/** 来源端徽标配色：人工端（网页/桌面/App）用中性色区分，系统自动用灰色，历史未标注用虚线 */
function sourceClass(source: WriteSource): string {
  switch (source) {
    case 'desktop-workbench': return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700'
    case 'mobile-app': return 'border-sky-500/40 bg-sky-500/10 text-sky-700'
    case 'web': return 'border-indigo-500/40 bg-indigo-500/10 text-indigo-700'
    case 'system': return 'border bg-muted text-muted-foreground'
    default: return 'border border-dashed text-muted-foreground'
  }
}

function actionClass(action: OperationLogActionType): string {
  switch (action) {
    case 'PRICE_CHANGE': return 'border-blue-500/40 bg-blue-500/10 text-blue-700'
    case 'COMP': return 'border-purple-500/40 bg-purple-500/10 text-purple-700'
    case 'ORDER_CANCEL': return 'border-destructive/40 bg-destructive/10 text-destructive'
    case 'ITEM_STATUS_CHANGE': return 'border-amber-500/40 bg-amber-500/10 text-amber-700'
    default: return 'border bg-muted'
  }
}

function resetFilters(): void {
  filterStoreId.value = ''
  filterAction.value = ''
  filterSource.value = ''
  filterFrom.value = ''
  filterTo.value = ''
  page.value = 1
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">操作日志</h2>
      <p class="mt-1 text-xs text-muted-foreground">{{ OPERATION_LOG_SCOPE_NOTE }}</p>
    </div>

    <div class="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4">
      <label v-if="isCrossStore" class="flex flex-col gap-1 text-xs">
        <span>门店</span>
        <select v-model="filterStoreId" class="h-9 w-44 rounded-md border bg-background px-2 text-sm" aria-label="门店筛选" @change="page = 1">
          <option value="">全部门店</option>
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>动作</span>
        <select v-model="filterAction" class="h-9 w-40 rounded-md border bg-background px-2 text-sm" @change="page = 1">
          <option value="">全部动作</option>
          <option v-for="a in OPERATION_LOG_ACTION_TYPES" :key="a" :value="a">
            {{ OPERATION_LOG_ACTION_LABELS[a] }}
          </option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>来源端</span>
        <select v-model="filterSource" class="h-9 w-36 rounded-md border bg-background px-2 text-sm" aria-label="来源端筛选" @change="page = 1">
          <option value="">全部来源</option>
          <option v-for="s in WRITE_SOURCES" :key="s" :value="s">{{ WRITE_SOURCE_LABELS[s] }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>起始日</span>
        <input v-model="filterFrom" type="date" class="h-9 rounded-md border px-2 text-sm" @change="page = 1" />
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>结束日</span>
        <input v-model="filterTo" type="date" class="h-9 rounded-md border px-2 text-sm" @change="page = 1" />
      </label>
      <button class="ml-auto h-9 rounded-md border px-3 text-sm" @click="resetFilters">重置筛选</button>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-sm">
        <thead class="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">时间</th>
            <th class="px-3 py-2 font-medium">动作</th>
            <th class="px-3 py-2 font-medium">对象</th>
            <th class="px-3 py-2 font-medium">变更</th>
            <th class="px-3 py-2 font-medium">原因</th>
            <th class="px-3 py-2 font-medium">操作人</th>
            <th class="px-3 py-2 font-medium">来源端</th>
            <th class="px-3 py-2 font-medium">门店</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="8" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="8" class="px-3 py-8 text-center text-destructive">
              读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="8" class="px-3 py-8 text-center text-muted-foreground">暂无符合条件的操作日志</td>
          </tr>
          <tr v-for="log in rows" :key="log.id" class="border-b last:border-b-0">
            <td class="whitespace-nowrap px-3 py-2 text-xs">{{ formatTime(log.createdAt) }}</td>
            <td class="px-3 py-2">
              <span class="rounded border px-1.5 py-0.5 text-xs" :class="actionClass(log.action)">
                {{ OPERATION_LOG_ACTION_LABELS[log.action] }}
              </span>
            </td>
            <td class="px-3 py-2 text-xs">
              <p class="font-medium text-foreground">
                {{ OPERATION_LOG_TARGET_LABELS[log.targetType] }}
              </p>
              <p class="text-muted-foreground">{{ log.targetLabel || log.targetId }}</p>
            </td>
            <td class="px-3 py-2 text-xs">{{ describeChange(log) }}</td>
            <td class="max-w-48 px-3 py-2 text-xs text-muted-foreground">{{ log.reason ?? '—' }}</td>
            <td class="whitespace-nowrap px-3 py-2 text-xs">{{ log.operatorName }}</td>
            <td class="whitespace-nowrap px-3 py-2">
              <span class="rounded border px-1.5 py-0.5 text-xs" :class="sourceClass(log.source)">
                {{ WRITE_SOURCE_LABELS[log.source] ?? log.source }}
              </span>
            </td>
            <td class="whitespace-nowrap px-3 py-2 text-xs">{{ storeName(log.storeId) }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span>共 {{ total }} 条{{ isFetching ? ' · 加载中…' : '' }}</span>
      <div class="flex items-center gap-2">
        <button class="h-8 rounded-md border px-3 disabled:opacity-50" :disabled="page <= 1" @click="page -= 1">
          上一页
        </button>
        <span>{{ page }} / {{ totalPages }}</span>
        <button
          class="h-8 rounded-md border px-3 disabled:opacity-50"
          :disabled="page >= totalPages"
          @click="page += 1"
        >
          下一页
        </button>
      </div>
    </div>
  </section>
</template>
