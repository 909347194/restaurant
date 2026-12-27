<script setup lang="ts">
/**
 * 店长工作台 · 日结（本店）：列表 + 详情 + 锁定 / 反结。
 *
 * 打烊后一步完成「看当日汇总 → 锁定」；已锁定可反结（必填原因，写审计链）。
 * 只看本店：storeId 由宿主注入，列表查询锁死 storeId，不允许用户改门店。
 * 写按钮由宿主按权限码（settlement:lock 或 pos:daily:write 任一）决定是否显示。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@restaurant/ui'
import {
  SETTLEMENT_ACTION_LABELS,
  SETTLEMENT_STATUS,
  SETTLEMENT_STATUS_LABELS,
  beijingBizDate,
  type ListSettlementsQuery,
  type Settlement,
} from '@restaurant/shared'
import type { HttpClient } from '@/api/http'
import { formatDateTime } from '@/shared/utils/date'
import { formatMoney } from '@/shared/utils/money'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'
import ErrorState from '@/shared/feedback/ErrorState.vue'
import { createSettlementApi } from '../api/settlement.api'

const props = withDefaults(
  defineProps<{
    storeId: string
    apiClient: HttpClient
    /** 锁定/反结按钮是否可见：settlement:lock 或 pos:daily:write 任一 */
    canWrite?: boolean
  }>(),
  { canWrite: false },
)

const api = createSettlementApi(props.apiClient)
const queryClient = useQueryClient()
const canWrite = computed(() => props.canWrite)

/** 默认本月：起 = 月初（北京自然日），止 = 今天 */
function monthRange(value: Date = new Date()): { from: string; to: string } {
  const today = beijingBizDate(value)
  return { from: `${today.slice(0, 7)}-01`, to: today }
}
const initial = monthRange()
const filterFrom = ref(initial.from)
const filterTo = ref(initial.to)
const filterStatus = ref<Settlement['status'] | ''>('')
const page = ref(1)

const params = computed<Partial<ListSettlementsQuery>>(() => ({
  page: page.value,
  pageSize: 20,
  storeId: props.storeId,
  from: filterFrom.value || undefined,
  to: filterTo.value || undefined,
  status: filterStatus.value || undefined,
}))

const { data, isPending, isError, refetch } = useQuery({
  queryKey: computed(() => ['manager-settlements', props.storeId, params.value]),
  queryFn: () => api.list(params.value),
  enabled: computed(() => !!props.storeId),
  // 总部（web 管理端）也可能锁定/反结：30s 轮询，本页「今日锁定状态」不会停在旧值
  refetchInterval: 30_000,
})
const rows = computed<Settlement[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function onFilterChange(): void {
  page.value = 1
}

function statusVariant(status: Settlement['status']): string {
  return status === SETTLEMENT_STATUS.LOCKED
    ? 'border-destructive/40 bg-destructive/10 text-destructive'
    : 'border-green-500/40 bg-green-500/10 text-green-700'
}

// ---------- 详情 ----------
const detailOpen = ref(false)
const detailTarget = ref<Settlement | null>(null)
const {
  data: detailData,
  isPending: detailPending,
  isError: detailError,
  refetch: refetchDetail,
} = useQuery({
  queryKey: computed(() => ['manager-settlement', detailTarget.value?.id]),
  queryFn: () =>
    detailTarget.value ? api.detail(detailTarget.value.id) : Promise.resolve(null),
  enabled: computed(() => detailOpen.value && !!detailTarget.value),
})
async function openDetail(row: Settlement): Promise<void> {
  detailTarget.value = row
  detailOpen.value = true
  await refetchDetail()
}

async function reloadAfterWrite(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ['manager-settlements', props.storeId] })
  if (detailOpen.value) await refetchDetail()
}

// ---------- 锁定（未锁定 → 已锁定） ----------
/**
 * 锁定入口有两种：列表里已存在的未锁定单（反结过的），以及「今天还没有日结单」时首次锁定。
 * 后者是打烊后的常规路径——日结行只在首次锁定时才创建，所以不能只从列表行进入。
 */
const lockOpen = ref(false)
const lockBizDate = ref(beijingBizDate())
const lockNote = ref('')
const locking = ref(false)
const todayBizDate = beijingBizDate()
/** 今日日结单（未锁定过则不存在） */
const todaySettlement = computed<Settlement | null>(
  () => rows.value.find((r) => r.bizDate === todayBizDate) ?? null,
)
const todayLocked = computed(() => todaySettlement.value?.status === SETTLEMENT_STATUS.LOCKED)
function openLock(row: Settlement): void {
  lockBizDate.value = row.bizDate
  lockNote.value = ''
  lockOpen.value = true
}
function openLockToday(): void {
  lockBizDate.value = todayBizDate
  lockNote.value = ''
  lockOpen.value = true
}
async function submitLock(): Promise<void> {
  if (!lockBizDate.value) {
    toast.error('请选择要锁定的营业日')
    return
  }
  if (lockBizDate.value > todayBizDate) {
    toast.error('不能锁定未来的营业日')
    return
  }
  locking.value = true
  try {
    await api.lock({
      storeId: props.storeId,
      bizDate: lockBizDate.value,
      note: lockNote.value.trim() || undefined,
    })
    toast.success(`${lockBizDate.value} 日结已锁定`)
    lockOpen.value = false
    await reloadAfterWrite()
  } catch {
    // 请求层统一 toast（含「已锁定重复锁」等后端文案）
  } finally {
    locking.value = false
  }
}

// ---------- 反结（已锁定 → 未锁定，必填原因） ----------
const unlockOpen = ref(false)
const unlockTarget = ref<Settlement | null>(null)
const unlockReason = ref('')
const unlocking = ref(false)
function openUnlock(row: Settlement): void {
  unlockTarget.value = row
  unlockReason.value = ''
  unlockOpen.value = true
}
async function submitUnlock(): Promise<void> {
  const target = unlockTarget.value
  if (!target) return
  if (!unlockReason.value.trim()) {
    toast.error('请填写反结原因')
    return
  }
  unlocking.value = true
  try {
    await api.unlock(target.id, { reason: unlockReason.value.trim() })
    toast.success('已反结解锁')
    unlockOpen.value = false
    await reloadAfterWrite()
  } catch {
    // 请求层统一 toast
  } finally {
    unlocking.value = false
  }
}

/** 未锁定可锁；已锁定可反结 */
function canLock(row: Settlement): boolean {
  return canWrite.value && row.status === SETTLEMENT_STATUS.OPEN
}
function canUnlock(row: Settlement): boolean {
  return canWrite.value && row.status === SETTLEMENT_STATUS.LOCKED
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold">日结</h2>
        <p class="mt-1 text-xs text-muted-foreground">
          按门店 × 北京自然日锁定：锁定后该日不再接受收款与售后登记；反结须填写原因并留痕。本页只做本店日结，不产生收银动作。
        </p>
      </div>
      <div class="flex items-center gap-2">
        <span
          class="rounded-full border px-2.5 py-1 text-xs font-medium"
          :class="todayLocked
            ? 'border-destructive/40 bg-destructive/10 text-destructive'
            : 'border-green-500/40 bg-green-500/10 text-green-700'"
        >今日 {{ todayBizDate }} · {{ todayLocked ? '已锁定' : '未锁定' }}</span>
        <button
          v-if="canWrite && !todayLocked"
          class="h-10 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
          @click="openLockToday"
        >锁定今日营业日</button>
      </div>
    </div>

    <!-- 筛选：默认本月 -->
    <div class="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4">
      <label class="flex flex-col gap-1 text-xs">
        <span>起始日</span>
        <input
          v-model="filterFrom"
          type="date"
          class="h-10 rounded-lg border px-2 text-sm"
          @change="onFilterChange"
        />
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>结束日</span>
        <input
          v-model="filterTo"
          type="date"
          class="h-10 rounded-lg border px-2 text-sm"
          @change="onFilterChange"
        />
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>状态</span>
        <select
          v-model="filterStatus"
          class="h-10 rounded-lg border bg-background px-2 text-sm"
          @change="onFilterChange"
        >
          <option value="">全部</option>
          <option :value="SETTLEMENT_STATUS.OPEN">
            {{ SETTLEMENT_STATUS_LABELS[SETTLEMENT_STATUS.OPEN] }}
          </option>
          <option :value="SETTLEMENT_STATUS.LOCKED">
            {{ SETTLEMENT_STATUS_LABELS[SETTLEMENT_STATUS.LOCKED] }}
          </option>
        </select>
      </label>
      <span class="ml-auto text-xs text-muted-foreground">本店 · 共 {{ total }} 条</span>
    </div>

    <div class="rounded-lg border bg-card">
      <table class="w-full text-sm">
        <thead class="border-b text-left text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">营业日</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">锁定操作</th>
            <th class="px-3 py-2 font-medium">反结操作</th>
            <th class="px-3 py-2 text-right font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="5" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="5" class="px-3 py-8">
              <ErrorState message="日结单加载失败" hint="请检查网络后重试" @retry="() => refetch()" />
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="5" class="px-3 py-8 text-center text-muted-foreground">该区间暂无日结单</td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-0">
            <td class="px-3 py-2 font-medium">{{ row.bizDate }}</td>
            <td class="px-3 py-2">
              <span class="rounded-full border px-2 py-0.5 text-xs" :class="statusVariant(row.status)">
                {{ SETTLEMENT_STATUS_LABELS[row.status] }}
              </span>
            </td>
            <td class="px-3 py-2 text-xs text-muted-foreground">
              <template v-if="row.lockedAt">
                {{ formatDateTime(row.lockedAt) }} · {{ row.lockedByName ?? '—' }}
              </template>
              <template v-else>—</template>
            </td>
            <td class="px-3 py-2 text-xs text-muted-foreground">
              <template v-if="row.unlockedAt">
                {{ formatDateTime(row.unlockedAt) }} · {{ row.unlockedByName ?? '—' }}
              </template>
              <template v-else>—</template>
            </td>
            <td class="px-3 py-2 text-right">
              <button class="h-10 rounded-lg px-3 text-sm font-medium text-primary hover:bg-muted" @click="openDetail(row)">详情</button>
              <button
                v-if="canLock(row)"
                class="ml-1 h-10 rounded-lg px-3 text-sm font-medium text-primary hover:bg-muted"
                @click="openLock(row)"
              >锁定日结</button>
              <button
                v-if="canUnlock(row)"
                class="ml-1 h-10 rounded-lg px-3 text-sm font-medium text-destructive hover:bg-muted"
                @click="openUnlock(row)"
              >反结</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
        <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
        <div class="flex gap-2">
          <button class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40" :disabled="page <= 1" @click="page--">
            上一页
          </button>
          <button
            class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40"
            :disabled="page * 20 >= total"
            @click="page++"
          >下一页</button>
        </div>
      </div>
    </div>

    <!-- 详情：当日汇总 + 审计链 -->
    <Dialog v-model:open="detailOpen">
      <DialogContent class="flex max-h-[85vh] w-[620px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[620px]">
        <!-- 不按 detailData 加 v-if：首次打开查询仍在 pending 时也要渲染标题与加载态，否则是空白弹窗 -->
        <template>
          <DialogHeader class="border-b px-6 py-4">
            <DialogTitle>{{ detailData?.bizDate ?? detailTarget?.bizDate ?? '' }} · 本店日结</DialogTitle>
            <DialogDescription>
              状态 {{ detailData ? SETTLEMENT_STATUS_LABELS[detailData.status] : '—' }} · 汇总取资金日报同口径
            </DialogDescription>
          </DialogHeader>
          <div class="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            <div v-if="detailPending" class="py-6 text-center text-sm text-muted-foreground">加载中…</div>
            <ErrorState v-else-if="detailError" message="日结详情加载失败" card @retry="() => refetchDetail()" />
            <template v-else-if="detailData">
              <div v-if="detailData.summary" class="grid grid-cols-3 gap-3">
                <div class="rounded-lg border p-3">
                  <p class="text-xs text-muted-foreground">订单数</p>
                  <p class="mt-1 text-lg font-semibold">{{ detailData.summary.orderCount }}</p>
                </div>
                <div class="rounded-lg border p-3">
                  <p class="text-xs text-muted-foreground">营业额</p>
                  <p class="mt-1 text-lg font-semibold">{{ formatMoney(detailData.summary.grossAmount) }}</p>
                </div>
                <div class="rounded-lg border p-3">
                  <p class="text-xs text-muted-foreground">净额</p>
                  <p class="mt-1 text-lg font-semibold text-primary">{{ formatMoney(detailData.summary.netAmount) }}</p>
                </div>
                <div class="rounded-lg border p-3">
                  <p class="text-xs text-muted-foreground">退款</p>
                  <p class="mt-1 text-lg font-semibold">{{ formatMoney(detailData.summary.refundAmount) }}</p>
                </div>
                <div class="rounded-lg border p-3">
                  <p class="text-xs text-muted-foreground">折扣</p>
                  <p class="mt-1 text-lg font-semibold">{{ formatMoney(detailData.summary.discountAmount) }}</p>
                </div>
                <div class="rounded-lg border p-3">
                  <p class="text-xs text-muted-foreground">调整次数</p>
                  <p class="mt-1 text-lg font-semibold">{{ detailData.summary.adjustmentCount }}</p>
                </div>
              </div>
              <div>
                <p class="mb-2 text-xs font-medium text-muted-foreground">锁定 / 反结审计</p>
                <ol class="space-y-3 border-l pl-4">
                  <li v-for="e in detailData.events ?? []" :key="e.id" class="relative text-sm">
                    <span class="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary"></span>
                    <div class="flex items-center gap-2">
                      <span class="font-medium">{{ SETTLEMENT_ACTION_LABELS[e.action] }}</span>
                      <span class="text-xs text-muted-foreground">{{ formatDateTime(e.createdAt) }}</span>
                    </div>
                    <p v-if="e.reason" class="text-xs text-muted-foreground">{{ e.reason }}</p>
                    <p v-if="e.actorName" class="text-xs text-muted-foreground">操作：{{ e.actorName }}</p>
                  </li>
                  <li v-if="(detailData.events ?? []).length === 0" class="text-sm text-muted-foreground">
                    暂无审计记录
                  </li>
                </ol>
              </div>
            </template>
          </div>
          <DialogFooter
            v-if="detailData && (canLock(detailData) || canUnlock(detailData))"
            class="border-t px-6 py-4"
          >
            <button
              v-if="canLock(detailData)"
              class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground"
              @click="openLock(detailData)"
            >锁定日结</button>
            <button
              v-if="canUnlock(detailData)"
              class="h-10 rounded-lg bg-destructive px-4 text-sm text-white"
              @click="openUnlock(detailData)"
            >反结解锁</button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>

    <!-- 锁定确认 -->
    <ConfirmDialog
      v-model:open="lockOpen"
      :title="`锁定日结 · ${lockBizDate}`"
      description="锁定后该门店该日不再接受收款与售后登记；如需写入须先反结。"
      confirm-text="确认锁定"
      :loading="locking"
      @confirm="submitLock"
    >
      <label class="mt-3 flex flex-col gap-1 text-sm">
        <span>营业日</span>
        <input
          v-model="lockBizDate"
          type="date"
          :max="todayBizDate"
          class="h-10 rounded-lg border px-3"
          aria-label="锁定营业日"
        />
      </label>
      <label class="mt-3 flex flex-col gap-1 text-sm">
        <span>锁定说明（可选，审计留痕）</span>
        <input v-model="lockNote" class="h-10 rounded-lg border px-3" placeholder="如：今日营业结束正常日结" />
      </label>
    </ConfirmDialog>

    <!-- 反结：危险操作，必填原因 -->
    <ConfirmDialog
      v-model:open="unlockOpen"
      :title="`反结解锁 · ${unlockTarget?.bizDate ?? ''}`"
      description="这是资金闸门危险操作：反结后将允许该门店该日重新写入收款与售后。请填写原因，将写入审计链供追溯。"
      confirm-text="确认反结"
      danger
      :loading="unlocking"
      @confirm="submitUnlock"
    >
      <label class="mt-3 flex flex-col gap-1 text-sm">
        <span>反结原因（必填）</span>
        <textarea
          v-model="unlockReason"
          rows="3"
          class="rounded-lg border px-3 py-2 text-sm"
          placeholder="如：补录漏单 / 财务更正"
        />
      </label>
    </ConfirmDialog>
  </section>
</template>
