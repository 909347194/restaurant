<script setup lang="ts">
/**
 * 日结单（店外管理端）：按门店 × 北京自然日查看日结状态、锁定/反结与审计。
 * 边界：只做店外锁定/反结与审计，不产生收银动作；开班/结班/交接归 desktop 店内端。
 * 反结是资金闸门危险操作：必填原因 + 危险按钮二次确认（表单即确认步骤，不再叠加一层确认框）。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PAGE_ACCESS_PERMISSION,
  PAYMENT_METHOD_LABELS,
  PERMISSIONS,
  SETTLEMENT_ACTION_LABELS,
  SETTLEMENT_SCOPE_NOTE,
  SETTLEMENT_STATUS,
  SETTLEMENT_STATUS_LABELS,
  beijingBizDate,
  type ListSettlementsQuery,
  type ReconciliationReport,
  type ReconciliationRow,
  type Settlement,
} from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '@/modules/store/store-context'
import { settlementApi } from '../api/settlement.api'
import { buildReconciliationSheets, reconciliationFileName } from '../lib/reconciliation-export'
import WriteSourceBadge from '@/shared/feedback/WriteSourceBadge.vue'
import { formatBeijingDateTime } from '@/shared/utils/date'
import { exportExcel } from '@/shared/utils/export-excel'

const queryClient = useQueryClient()
const auth = useAuthStore()
/** 写门槛（锁定/反结）按功能权限码判定（settlement:lock，与后端 requirePermission 同源，账号例外生效） */
const canManage = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.dailySettlement))

const money = (n: number) => `¥${n.toFixed(2)}`
const fmt = (v: string | null) => formatBeijingDateTime(v)

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
const storeName = (id: string) => storeList.value.find((s) => s.id === id)?.name ?? '—'

const filterStatus = ref<Settlement['status'] | ''>('')
const filterFrom = ref('')
const filterTo = ref('')
const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed<Partial<ListSettlementsQuery>>(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
  status: filterStatus.value || undefined,
  from: filterFrom.value || undefined,
  to: filterTo.value || undefined,
}))

const { data, isPending, isError, error, refetch } = useQuery({
  queryKey: computed(() => ['settlements', params.value]),
  queryFn: () => settlementApi.list(params.value),
  refetchInterval: 30_000,
})
const rows = computed<Settlement[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

// ---------- 今日日结进度：日结行只在首次锁定时创建，光看「无行」分不清是没营业还是没锁 ----------
const today = beijingBizDate()
const todayLockedQuery = useQuery({
  queryKey: computed(() => ['settlements-today-locked', today, storeId.value]),
  queryFn: () =>
    settlementApi.list({
      page: 1,
      pageSize: 100,
      from: today,
      to: today,
      status: SETTLEMENT_STATUS.LOCKED,
      ...(storeId.value ? { storeId: storeId.value } : {}),
    }),
  refetchInterval: 30_000,
})
/** 当前口径下的门店（选了单店就只看这家） */
const todayStores = computed(() =>
  storeId.value ? storeList.value.filter((s) => s.id === storeId.value) : storeList.value,
)
const todayLockedIds = computed(
  () => new Set((todayLockedQuery.data.value?.list ?? []).map((r) => r.storeId)),
)
const todayUnlockedStores = computed(() =>
  todayStores.value.filter((s) => !todayLockedIds.value.has(s.id)),
)
const todayLockedCount = computed(
  () => todayStores.value.length - todayUnlockedStores.value.length,
)

function statusVariant(status: Settlement['status']): string {
  return status === SETTLEMENT_STATUS.LOCKED
    ? 'border-destructive/40 bg-destructive/10 text-destructive'
    : 'border-green-500/40 bg-green-500/10 text-green-700'
}

// ---------- 日结对账清单导出 + 缺流水号补录（轻量对账：收款流水 vs 渠道账单人工核对） ----------
const reconStoreId = ref('')
const reconBizDate = ref(beijingBizDate())
const reconLoading = ref(false)
const reconResult = ref<ReconciliationReport | null>(null)
watch(
  storeId,
  (value) => {
    if (value) reconStoreId.value = value
  },
  { immediate: true },
)
watch(
  storeList,
  (list) => {
    if (!reconStoreId.value && list.length > 0) reconStoreId.value = list[0]!.id
  },
  { immediate: true },
)

/** 补录门槛与后端同口径：settlement:lock（日结写）或 order:adjust:write 任一命中 */
const canBackfill = computed(
  () =>
    auth.hasPermission(PERMISSIONS.SETTLEMENT_LOCK) ||
    auth.hasPermission(PERMISSIONS.ORDER_ADJUST_WRITE),
)
/** 当前清单里缺流水号的订单（只有渠道收款方式会出现） */
const reconMissingRows = computed<ReconciliationRow[]>(
  () => (reconResult.value?.rows ?? []).filter((row) => row.missingChannelTxn),
)
const reconLocked = computed(
  () => reconResult.value?.settlementStatus === SETTLEMENT_STATUS.LOCKED,
)
/** 每行补录输入：orderId → 流水号草稿（只在本次清单结果内有意义） */
const backfillInputs = ref<Record<string, string>>({})
const backfillSavingId = ref<string | null>(null)

async function exportReconciliation(): Promise<void> {
  if (!reconStoreId.value || !reconBizDate.value) return
  reconLoading.value = true
  try {
    const report = await settlementApi.reconciliation({
      storeId: reconStoreId.value,
      bizDate: reconBizDate.value,
    })
    backfillInputs.value = {}
    reconResult.value = report
    await exportExcel(reconciliationFileName(report), buildReconciliationSheets(report))
    if (report.summary.orderCount === 0) {
      toast.info(`${report.bizDate} ${report.storeName} 没有已收款订单`)
    } else if (report.summary.missingChannelTxnCount > 0) {
      toast.warning(
        `对账清单已导出 ${report.summary.orderCount} 笔，其中 ${report.summary.missingChannelTxnCount} 笔渠道收款缺流水号，请补录后再核对`,
      )
    } else {
      toast.success(`对账清单已导出 ${report.summary.orderCount} 笔，渠道流水号已齐`)
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '导出对账清单失败')
  } finally {
    reconLoading.value = false
  }
}

/** 补录成功后重新拉清单：该行 missingChannelTxn 变 false、缺流水号计数与导出内容同步更新 */
async function saveBackfill(row: ReconciliationRow): Promise<void> {
  const value = (backfillInputs.value[row.orderId] ?? '').trim()
  if (!value || backfillSavingId.value) return
  backfillSavingId.value = row.orderId
  try {
    await settlementApi.backfillChannelTxn(row.orderId, value)
    toast.success(`订单 ${row.orderNo} 已补录渠道流水号`)
    const report = await settlementApi.reconciliation({
      storeId: reconStoreId.value,
      bizDate: reconBizDate.value,
    })
    reconResult.value = report
    delete backfillInputs.value[row.orderId]
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '补录流水号失败')
  } finally {
    backfillSavingId.value = null
  }
}

// ---------- 详情 ----------
const detailOpen = ref(false)
const detailTarget = ref<Settlement | null>(null)
const { data: detailData, isPending: detailPending, refetch: refetchDetail } = useQuery({
  queryKey: computed(() => ['settlement', detailTarget.value?.id]),
  queryFn: () => (detailTarget.value ? settlementApi.detail(detailTarget.value.id) : Promise.resolve(null)),
  enabled: computed(() => detailOpen.value && !!detailTarget.value),
})
async function openDetail(row: Settlement): Promise<void> {
  detailTarget.value = row
  detailOpen.value = true
  await refetchDetail()
}

// ---------- 锁定 ----------
const lockOpen = ref(false)
const lockStoreId = ref('')
const lockDate = ref(beijingBizDate())
const locking = ref(false)
function openLock(): void {
  lockStoreId.value = storeId.value || storeList.value[0]?.id || ''
  lockDate.value = beijingBizDate()
  lockOpen.value = true
}
async function submitLock(): Promise<void> {
  if (!lockStoreId.value || !lockDate.value) return
  locking.value = true
  try {
    await settlementApi.lock({ storeId: lockStoreId.value, bizDate: lockDate.value })
    toast.success('日结已锁定')
    lockOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['settlements'] })
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '锁定失败')
  } finally {
    locking.value = false
  }
}

// ---------- 反结（危险操作，必填原因） ----------
const unlockTarget = ref<Settlement | null>(null)
const unlockOpen = ref(false)
const unlockReason = ref('')
const unlocking = ref(false)
function openUnlock(row: Settlement): void {
  unlockTarget.value = row
  unlockReason.value = ''
  unlockOpen.value = true
}
async function doUnlock(): Promise<void> {
  const target = unlockTarget.value
  if (!target || !unlockReason.value.trim()) return
  unlocking.value = true
  try {
    await settlementApi.unlock(target.id, { reason: unlockReason.value.trim() })
    toast.success('已反结解锁')
    unlockOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['settlements'] })
    if (detailOpen.value) await refetchDetail()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '反结失败')
  } finally {
    unlocking.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">日结单</h2>
      <p class="mt-1 text-xs text-muted-foreground">{{ SETTLEMENT_SCOPE_NOTE }}</p>
    </div>

    <div
      v-if="todayStores.length > 0"
      class="flex flex-wrap items-center gap-2 rounded-lg border px-4 py-2.5 text-sm"
      :class="todayUnlockedStores.length === 0
        ? 'border-green-500/40 bg-green-500/5'
        : 'border-amber-500/40 bg-amber-500/5'"
    >
      <span class="font-medium">今日（{{ today }}）日结</span>
      <span class="tabular-nums">{{ todayLockedCount }} / {{ todayStores.length }} 家已锁定</span>
      <template v-if="todayUnlockedStores.length > 0">
        <span class="text-muted-foreground">未锁定：</span>
        <span v-for="s in todayUnlockedStores" :key="s.id" class="rounded border px-1.5 py-0.5 text-xs">
          {{ s.name }}
        </span>
      </template>
      <span v-else class="text-green-700">全部门店已锁定</span>
    </div>

    <div class="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4">
      <label v-if="isCrossStore" class="flex flex-col gap-1 text-xs">
        <span>门店</span>
        <select v-model="storeId" class="h-9 w-44 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option value="">全部门店</option>
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>状态</span>
        <select v-model="filterStatus" class="h-9 w-32 rounded-md border bg-background px-2 text-sm" @change="page = 1">
          <option value="">全部</option>
          <option :value="SETTLEMENT_STATUS.OPEN">{{ SETTLEMENT_STATUS_LABELS[SETTLEMENT_STATUS.OPEN] }}</option>
          <option :value="SETTLEMENT_STATUS.LOCKED">{{ SETTLEMENT_STATUS_LABELS[SETTLEMENT_STATUS.LOCKED] }}</option>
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
      <button
        v-if="canManage"
        class="ml-auto h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground"
        @click="openLock"
      >锁定营业日</button>
    </div>

    <!-- 轻量对账：导出某店某营业日的收款明细 xlsx，与微信/支付宝/银行渠道账单逐笔核对 -->
    <div class="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4">
      <div class="mr-2 max-w-xs">
        <div class="text-sm font-medium">日结对账清单</div>
        <div class="mt-0.5 text-xs text-muted-foreground">
          导出 xlsx：按支付方式汇总 + 逐笔流水号，与渠道账单核对；口径同日结单（按下单业务日）
        </div>
      </div>
      <label class="flex flex-col gap-1 text-xs">
        <span>门店</span>
        <select v-model="reconStoreId" class="h-9 w-44 rounded-md border bg-background px-2 text-sm" aria-label="对账门店">
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-xs">
        <span>营业日（北京自然日）</span>
        <input v-model="reconBizDate" type="date" class="h-9 rounded-md border px-2 text-sm" aria-label="对账营业日" />
      </label>
      <button
        class="ml-auto h-9 rounded-md border px-4 text-sm hover:bg-muted disabled:opacity-50"
        :disabled="reconLoading || !reconStoreId || !reconBizDate"
        @click="exportReconciliation"
      >{{ reconLoading ? '导出中…' : '导出对账清单' }}</button>
      <div v-if="reconResult" class="w-full border-t pt-3">
        <p class="text-xs text-muted-foreground">
          最近导出：{{ reconResult.bizDate }} · {{ reconResult.storeName }} · {{ reconResult.summary.orderCount }} 笔 · 应收 {{ money(reconResult.summary.totalAmount) }}
          <span v-if="reconResult.summary.missingChannelTxnCount > 0" class="text-destructive">
            · 缺流水号 {{ reconResult.summary.missingChannelTxnCount }} 笔（需补录后核对）
          </span>
          <span v-else class="text-green-700">· 渠道流水号已齐</span>
        </p>

        <!-- 缺流水号补录：对账闭环最后一环（仅渠道收款方式会出现；受日结锁定约束，锁定后需先反结） -->
        <div v-if="canBackfill" class="mt-3">
          <p v-if="reconMissingRows.length === 0" class="text-xs text-green-700">
            这份清单渠道收款流水号已齐，无需补录。
          </p>
          <template v-else>
            <p class="mb-2 text-xs text-muted-foreground">
              缺流水号订单 {{ reconMissingRows.length }} 笔：补登记后清单汇总与再次导出会同步更新。
              <span v-if="reconLocked" class="text-destructive">
                该营业日已日结锁定，需先反结才能补录。
              </span>
            </p>
            <div class="overflow-x-auto">
              <table class="w-full text-xs">
                <thead class="border-b text-left text-muted-foreground">
                  <tr>
                    <th class="px-2 py-1.5 font-medium">订单号</th>
                    <th class="px-2 py-1.5 font-medium">支付方式</th>
                    <th class="px-2 py-1.5 text-right font-medium">应收</th>
                    <th class="px-2 py-1.5 font-medium">收款人</th>
                    <th class="px-2 py-1.5 font-medium">渠道流水号</th>
                    <th class="px-2 py-1.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in reconMissingRows" :key="row.orderId" class="border-b last:border-0">
                    <td class="px-2 py-1.5 font-mono">{{ row.orderNo }}</td>
                    <td class="px-2 py-1.5">
                      {{ row.paymentMethod ? PAYMENT_METHOD_LABELS[row.paymentMethod] : '—' }}
                    </td>
                    <td class="px-2 py-1.5 text-right tabular-nums">{{ money(row.totalAmount) }}</td>
                    <td class="px-2 py-1.5">{{ row.paidByName ?? '—' }}</td>
                    <td class="px-2 py-1.5">
                      <input
                        v-model="backfillInputs[row.orderId]"
                        :disabled="reconLocked || backfillSavingId === row.orderId"
                        maxlength="64"
                        placeholder="输入/扫描渠道流水号"
                        class="h-8 w-56 rounded-md border bg-background px-2 text-xs disabled:opacity-50"
                        :aria-label="`订单 ${row.orderNo} 渠道流水号`"
                        @keyup.enter="saveBackfill(row)"
                      />
                    </td>
                    <td class="px-2 py-1.5 text-right">
                      <button
                        type="button"
                        class="h-8 rounded-md bg-primary px-3 text-primary-foreground disabled:opacity-50"
                        :disabled="reconLocked || backfillSavingId === row.orderId || !(backfillInputs[row.orderId] ?? '').trim()"
                        @click="saveBackfill(row)"
                      >{{ backfillSavingId === row.orderId ? '保存中…' : '保存' }}</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </div>
      </div>
    </div>

    <div class="rounded-lg border bg-card">
      <table class="w-full text-sm">
        <thead class="border-b text-left text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">业务日</th>
            <th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">锁定操作</th>
            <th class="px-3 py-2 font-medium">反结操作</th>
            <th class="px-3 py-2 text-right font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError">
            <td colspan="6" class="px-3 py-8 text-center text-destructive">
              读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
              <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
            </td>
          </tr>
          <tr v-else-if="rows.length === 0"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无日结单</td></tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-0">
            <td class="px-3 py-2 font-medium">{{ row.bizDate }}</td>
            <td class="px-3 py-2">{{ row.storeName ?? storeName(row.storeId) }}</td>
            <td class="px-3 py-2">
              <span class="rounded-full border px-2 py-0.5 text-xs" :class="statusVariant(row.status)">
                {{ SETTLEMENT_STATUS_LABELS[row.status] }}
              </span>
            </td>
            <td class="px-3 py-2 text-xs text-muted-foreground">
              <template v-if="row.lockedAt">{{ fmt(row.lockedAt) }} · {{ row.lockedByName }}</template>
              <template v-else>—</template>
            </td>
            <td class="px-3 py-2 text-xs text-muted-foreground">
              <template v-if="row.unlockedAt">{{ fmt(row.unlockedAt) }} · {{ row.unlockedByName }}</template>
              <template v-else>—</template>
            </td>
            <td class="px-3 py-2 text-right">
              <button class="text-sm text-primary hover:underline" @click="openDetail(row)">详情</button>
              <button
                v-if="canManage && row.status === SETTLEMENT_STATUS.LOCKED"
                class="ml-3 text-sm text-destructive hover:underline"
                @click="openUnlock(row)"
              >反结</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
        <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
        <div class="flex gap-2">
          <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page <= 1" @click="page--">上一页</button>
          <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page * 20 >= total" @click="page++">下一页</button>
        </div>
      </div>
    </div>

    <!-- 详情：当日汇总 + 审计链 -->
    <div v-if="detailOpen && detailTarget" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div class="flex max-h-[85vh] w-[620px] flex-col rounded-xl border bg-card p-6 shadow-lg">
        <div class="mb-4 flex items-start justify-between">
          <div>
            <h3 class="text-base font-semibold">{{ detailTarget.bizDate }} · {{ detailTarget.storeName ?? storeName(detailTarget.storeId) }}</h3>
            <p class="mt-1 text-xs text-muted-foreground">状态 {{ SETTLEMENT_STATUS_LABELS[detailTarget.status] }} · 汇总取资金日报同口径</p>
          </div>
          <button class="rounded border px-2 py-1 text-sm" @click="detailOpen = false">关闭</button>
        </div>
        <div v-if="detailPending" class="py-6 text-center text-sm text-muted-foreground">加载中…</div>
        <div v-else class="flex-1 space-y-5 overflow-y-auto">
          <div v-if="detailData?.summary" class="grid grid-cols-3 gap-3">
            <div class="rounded-lg border p-3">
              <p class="text-xs text-muted-foreground">订单数</p>
              <p class="mt-1 text-lg font-semibold">{{ detailData.summary.orderCount }}</p>
            </div>
            <div class="rounded-lg border p-3">
              <p class="text-xs text-muted-foreground">营业额</p>
              <p class="mt-1 text-lg font-semibold">{{ money(detailData.summary.grossAmount) }}</p>
            </div>
            <div class="rounded-lg border p-3">
              <p class="text-xs text-muted-foreground">净额</p>
              <p class="mt-1 text-lg font-semibold text-primary">{{ money(detailData.summary.netAmount) }}</p>
            </div>
          </div>
          <div>
            <p class="mb-2 text-xs font-medium text-muted-foreground">锁定 / 反结审计</p>
            <ol class="space-y-3 border-l pl-4">
              <li v-for="e in detailData?.events ?? []" :key="e.id" class="relative text-sm">
                <span class="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary"></span>
                <div class="flex items-center gap-2">
                  <span class="font-medium">{{ SETTLEMENT_ACTION_LABELS[e.action] }}</span>
                  <span class="text-xs text-muted-foreground">{{ fmt(e.createdAt) }}</span>
                </div>
                <p v-if="e.reason" class="text-xs text-muted-foreground">{{ e.reason }}</p>
                <p v-if="e.actorName || e.source" class="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span v-if="e.actorName">操作：{{ e.actorName }}</span>
                  <WriteSourceBadge :source="e.source" />
                </p>
              </li>
              <li v-if="(detailData?.events ?? []).length === 0" class="text-sm text-muted-foreground">暂无审计记录</li>
            </ol>
          </div>
        </div>
        <div v-if="canManage && detailTarget.status === SETTLEMENT_STATUS.LOCKED" class="mt-4 flex justify-end border-t pt-4">
          <button class="h-9 rounded-md bg-destructive px-4 text-sm text-white" @click="openUnlock(detailTarget)">反结解锁</button>
        </div>
      </div>
    </div>

    <!-- 锁定营业日 -->
    <div v-if="lockOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitLock">
        <h3 class="mb-1 text-base font-semibold">锁定营业日</h3>
        <p class="mb-4 text-xs text-muted-foreground">锁定后该门店该日不再接受收款与售后登记；如需写入须先反结。</p>
        <label class="flex flex-col gap-1 text-sm">
          <span>门店</span>
          <select v-model="lockStoreId" class="h-9 rounded-md border bg-background px-2">
            <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </label>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>业务日（北京自然日）</span>
          <input v-model="lockDate" type="date" class="h-9 rounded-md border px-3" />
        </label>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="lockOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="locking || !lockStoreId || !lockDate">确认锁定</button>
        </div>
      </form>
    </div>

    <!-- 反结：危险操作，必填原因 + 危险高亮确认 -->
    <div v-if="unlockOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" @click.self="unlockOpen = false">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="doUnlock">
        <h3 class="mb-1 text-base font-semibold">反结解锁 · {{ unlockTarget?.bizDate }}</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          这是资金闸门危险操作：反结后将允许该门店该日重新写入收款与售后。请填写原因，将写入审计链供追溯。
        </p>
        <label class="flex flex-col gap-1 text-sm">
          <span>反结原因（必填）</span>
          <textarea v-model="unlockReason" rows="3" class="rounded-md border px-3 py-2 text-sm" placeholder="如：补录漏单 / 财务更正" />
        </label>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="unlockOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-destructive px-4 text-sm text-white" :disabled="unlocking || !unlockReason.trim()">确认反结</button>
        </div>
      </form>
    </div>
  </section>
</template>
