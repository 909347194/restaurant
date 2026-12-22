<script setup lang="ts">
/**
 * 交班页（D7）：时间段 + 收银员 → 分渠道汇总（服务端自动算）+ 现金盘点（备用金/实收手输）
 * → 长短款 = 实收 - 备用金 - 应收（服务端算）。
 * 交班前提醒：本店还有未收款订单或待清台（SETTLED）桌台时置顶列出，点击直达对应桌台处理。
 * 权限：店长/经理（路由 meta.permissions 引用 POS_ACCESS_PERMISSION.cashier）。
 */
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import {
  CASH_SHIFT_CHANNEL_LABELS,
  createCashShiftSchema,
  type CashShiftReport,
} from "@restaurant/shared";
import { describeCashDiff, formatMoney } from "@/shared/utils/money";
import {
  formatDateTime,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from "@/shared/utils/date";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { usePosStore } from "@/stores/pos.store";
import { tableSessionApi } from "@/modules/session/api/session.api";
import { shiftApi } from "../api/shift.api";
import ErrorState from "@/shared/feedback/ErrorState.vue";

const authStore = useAuthStore();
const posStore = usePosStore();
const router = useRouter();
const queryClient = useQueryClient();
const storeId = computed(() => posStore.storeId);

const now = new Date();
const startLocal = ref(toDateTimeLocalValue(new Date(now.getFullYear(), now.getMonth(), now.getDate())));
const endLocal = ref(toDateTimeLocalValue(now));
const cashFloat = ref<number>(0);
const cashCounted = ref<number>(0);
const remark = ref("");
const submitting = ref(false);
const formError = ref("");
const latest = ref<CashShiftReport | null>(null);
const defaultsApplied = ref(false);

const listQuery = useQuery({
  queryKey: computed(() => ["cash-shifts", storeId.value]),
  queryFn: () => {
    const from = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const to = new Date().toISOString();
    return shiftApi.list({ storeId: storeId.value, from, to });
  },
  enabled: computed(() => Boolean(storeId.value)),
});

const history = computed(() =>
  [...(listQuery.data.value ?? [])].sort(
    (a, b) => new Date(b.endedAt).getTime() - new Date(a.endedAt).getTime(),
  ),
);

/** 交班前未收尾桌台：还有未收款订单（OPEN）或已结账待清台（SETTLED）——交班前先处理，现金账面才一致 */
const sessionsQuery = useQuery({
  queryKey: computed(() => ["table-sessions", storeId.value, "ALL"]),
  queryFn: () => tableSessionApi.list({ storeId: storeId.value }),
  enabled: computed(() => Boolean(storeId.value)),
  refetchInterval: 30_000,
});
const pendingSessions = computed(() =>
  (sessionsQuery.data.value ?? []).filter(
    (s) => (s.status === "OPEN" && s.unpaidCount > 0) || s.status === "SETTLED",
  ),
);

// 首次加载：默认接班时间 = 上一份交班结束时间；没有则从今日 00:00 起
watch(history, (list) => {
  if (defaultsApplied.value || list.length === 0) return;
  const last = list[0];
  if (!last) return;
  startLocal.value = toDateTimeLocalValue(new Date(last.endedAt));
  endLocal.value = toDateTimeLocalValue(new Date());
  defaultsApplied.value = true;
});

function resetForm() {
  const current = new Date();
  startLocal.value = toDateTimeLocalValue(current);
  endLocal.value = toDateTimeLocalValue(current);
  cashFloat.value = 0;
  cashCounted.value = 0;
  remark.value = "";
  formError.value = "";
}

async function submit() {
  if (!storeId.value || submitting.value) return;
  formError.value = "";
  const startedAt = fromDateTimeLocalValue(startLocal.value);
  const endedAt = fromDateTimeLocalValue(endLocal.value);
  const parsed = createCashShiftSchema.safeParse({
    storeId: storeId.value,
    startedAt,
    endedAt,
    cashFloat: Number(cashFloat.value),
    cashCounted: Number(cashCounted.value),
    ...(remark.value.trim() ? { remark: remark.value.trim() } : {}),
  });
  if (!parsed.success) {
    formError.value = parsed.error.issues[0]?.message ?? "请检查交班信息";
    return;
  }
  submitting.value = true;
  try {
    const report = await shiftApi.create(parsed.data);
    latest.value = report;
    toast.success(`交班完成 · ${describeCashDiff(report.cashDiff)}`);
    await queryClient.invalidateQueries({ queryKey: ["cash-shifts", storeId.value] });
  } catch {
    // 请求层统一提示
  } finally {
    submitting.value = false;
  }
}

const channelRows = computed(() => {
  if (!latest.value) return [];
  return latest.value.channelSummary.filter((row) => row.count > 0 || row.amount !== 0);
});
</script>

<template>
  <div class="flex h-full flex-col overflow-hidden">
    <header class="flex shrink-0 items-center justify-between border-b bg-card px-5 py-3">
      <div>
        <h1 class="text-lg font-semibold">交班</h1>
        <p class="text-xs text-muted-foreground">
          收银员 {{ authStore.user?.name }} · 渠道汇总与长短款由服务端计算
        </p>
      </div>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto p-5">
      <p v-if="!storeId" class="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
        请先选择门店
      </p>

      <div v-else class="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <!-- 交班前未收尾提醒：未收款单 / 待清台桌，点一下直达收款页 -->
        <section
          v-if="pendingSessions.length > 0"
          class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 xl:col-span-2"
        >
          <div class="font-medium">交班前还有 {{ pendingSessions.length }} 桌未收尾</div>
          <p class="mt-0.5 text-xs text-amber-800">
            未收款订单不计入本班应收现金，待清台桌仍占着桌台；建议处理完再交班，盘点才与账面一致。
          </p>
          <ul class="mt-2 flex flex-wrap gap-2">
            <li v-for="s in pendingSessions" :key="s.id">
              <button
                type="button"
                class="rounded-md border border-amber-300 bg-white/70 px-3 py-1.5 text-xs hover:bg-white"
                @click="router.push({ name: 'session-checkout', params: { id: s.id } })"
              >
                {{ s.tableName }} ·
                {{ s.status === "SETTLED" ? "待清台" : `未收 ${formatMoney(s.unpaidAmount)}` }}
                → 去处理
              </button>
            </li>
          </ul>
        </section>

        <!-- 交班表单 -->
        <section class="rounded-xl border bg-card p-5">
          <h2 class="mb-4 text-base font-semibold">本次交班</h2>
          <div class="space-y-4">
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">本班开始时间</span>
                <input v-model="startLocal" type="datetime-local" class="h-11 rounded-lg border px-3" />
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">本班结束时间</span>
                <input v-model="endLocal" type="datetime-local" class="h-11 rounded-lg border px-3" />
              </label>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">备用金（元）</span>
                <input
                  v-model.number="cashFloat"
                  type="number"
                  min="0"
                  step="0.01"
                  class="h-11 rounded-lg border px-3 text-lg tabular-nums"
                />
              </label>
              <label class="flex flex-col gap-1 text-sm">
                <span class="font-medium">实收现金盘点（元）</span>
                <input
                  v-model.number="cashCounted"
                  type="number"
                  min="0"
                  step="0.01"
                  class="h-11 rounded-lg border px-3 text-lg tabular-nums"
                />
              </label>
            </div>

            <label class="flex flex-col gap-1 text-sm">
              <span class="font-medium">备注（可选）</span>
              <input
                v-model="remark"
                type="text"
                maxlength="200"
                placeholder="如：交接事项、异常说明"
                class="h-11 rounded-lg border px-3"
              />
            </label>

            <p class="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              应收现金 = 本班现金渠道收款汇总（服务端自动算）；长短款 = 实收现金 - 备用金 - 应收现金。
              长款与短款如实展示，不以长补短。
            </p>

            <p v-if="formError" class="text-sm text-destructive">{{ formError }}</p>

            <div class="flex gap-2">
              <button
                type="button"
                class="h-12 flex-1 rounded-lg bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50"
                :disabled="submitting"
                @click="submit"
              >
                {{ submitting ? "提交中…" : "提交交班并打印交班单" }}
              </button>
              <button type="button" class="h-12 rounded-lg border px-4 text-sm hover:bg-muted" @click="resetForm">
                重置
              </button>
            </div>
          </div>
        </section>

        <!-- 交班结果 -->
        <section class="rounded-xl border bg-card p-5">
          <h2 class="mb-4 text-base font-semibold">交班结果</h2>
          <p v-if="!latest" class="py-16 text-center text-sm text-muted-foreground">
            提交交班后，这里显示渠道汇总与长短款
          </p>
          <div v-else class="space-y-4">
            <div class="grid grid-cols-2 gap-3">
              <div class="rounded-lg border bg-muted/30 p-3">
                <div class="text-xs text-muted-foreground">应收现金（自动）</div>
                <div class="mt-1 text-xl font-semibold tabular-nums">{{ formatMoney(latest.cashExpected) }}</div>
              </div>
              <div class="rounded-lg border bg-muted/30 p-3">
                <div class="text-xs text-muted-foreground">备用金</div>
                <div class="mt-1 text-xl font-semibold tabular-nums">{{ formatMoney(latest.cashFloat) }}</div>
              </div>
              <div class="rounded-lg border bg-muted/30 p-3">
                <div class="text-xs text-muted-foreground">实收现金</div>
                <div class="mt-1 text-xl font-semibold tabular-nums">{{ formatMoney(latest.cashCounted) }}</div>
              </div>
              <div
                class="rounded-lg border p-3"
                :class="latest.cashDiff === 0 ? 'bg-emerald-50' : latest.cashDiff > 0 ? 'bg-amber-50' : 'bg-red-50'"
              >
                <div class="text-xs text-muted-foreground">长短款</div>
                <div
                  class="mt-1 text-xl font-semibold tabular-nums"
                  :class="latest.cashDiff === 0 ? 'text-emerald-700' : latest.cashDiff > 0 ? 'text-amber-700' : 'text-red-600'"
                >
                  {{ describeCashDiff(latest.cashDiff) }}
                </div>
              </div>
            </div>

            <div>
              <div class="mb-2 text-sm font-medium">分渠道汇总</div>
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b text-left text-xs text-muted-foreground">
                    <th class="py-1.5 font-medium">渠道</th>
                    <th class="py-1.5 text-right font-medium">笔数</th>
                    <th class="py-1.5 text-right font-medium">金额</th>
                    <th class="py-1.5 text-right font-medium">找零</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in channelRows" :key="row.channel" class="border-b last:border-0">
                    <td class="py-2">{{ CASH_SHIFT_CHANNEL_LABELS[row.channel] }}</td>
                    <td class="py-2 text-right tabular-nums">{{ row.count }}</td>
                    <td class="py-2 text-right tabular-nums">{{ formatMoney(row.amount) }}</td>
                    <td class="py-2 text-right tabular-nums">{{ formatMoney(row.changeAmount) }}</td>
                  </tr>
                  <tr v-if="channelRows.length === 0">
                    <td colspan="4" class="py-6 text-center text-xs text-muted-foreground">本班无收款记录</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="text-xs text-muted-foreground">
              收银员 {{ latest.cashierName }} · {{ formatDateTime(latest.startedAt) }} ~
              {{ formatDateTime(latest.endedAt) }} · 交班单已提交云端打印任务
            </div>
          </div>
        </section>

        <!-- 历史交班 -->
        <section class="rounded-xl border bg-card p-5 xl:col-span-2">
          <div class="mb-3 flex items-center justify-between">
            <h2 class="text-base font-semibold">近 30 天交班记录</h2>
            <button class="rounded-md border px-3 py-1.5 text-xs hover:bg-muted" @click="listQuery.refetch()">
              刷新
            </button>
          </div>
          <p v-if="listQuery.isPending.value" class="py-8 text-center text-sm text-muted-foreground">加载中…</p>
          <ErrorState
            v-else-if="listQuery.isError.value"
            card
            message="交班记录加载失败"
            hint="请检查网络后重试"
            @retry="listQuery.refetch()"
          />
          <p v-else-if="history.length === 0" class="py-8 text-center text-sm text-muted-foreground">暂无交班记录</p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b text-left text-xs text-muted-foreground">
                  <th class="py-2 font-medium">交班时间</th>
                  <th class="py-2 font-medium">收银员</th>
                  <th class="py-2 text-right font-medium">应收现金</th>
                  <th class="py-2 text-right font-medium">备用金</th>
                  <th class="py-2 text-right font-medium">实收现金</th>
                  <th class="py-2 text-right font-medium">长短款</th>
                  <th class="py-2 font-medium">备注</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in history" :key="row.id" class="border-b last:border-0">
                  <td class="py-2.5 text-xs">{{ formatDateTime(row.createdAt) }}</td>
                  <td class="py-2.5">{{ row.cashierName }}</td>
                  <td class="py-2.5 text-right tabular-nums">{{ formatMoney(row.cashExpected) }}</td>
                  <td class="py-2.5 text-right tabular-nums">{{ formatMoney(row.cashFloat) }}</td>
                  <td class="py-2.5 text-right tabular-nums">{{ formatMoney(row.cashCounted) }}</td>
                  <td
                    class="py-2.5 text-right tabular-nums"
                    :class="row.cashDiff === 0 ? 'text-emerald-600' : 'text-red-600'"
                  >
                    {{ describeCashDiff(row.cashDiff) }}
                  </td>
                  <td class="max-w-[220px] truncate py-2.5 text-xs text-muted-foreground">
                    {{ row.remark ?? "—" }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
