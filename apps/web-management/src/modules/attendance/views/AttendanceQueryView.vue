<script setup lang="ts">
/**
 * 考勤查询（管理端 · 总部职能页，只读）：选门店 + 日期区间，查「工时汇总」与「每日看板」。
 *
 * 口径（2026-12-22）：
 * - 考勤由门店管理：补卡 / 复核（attendance:manage）与看板 / 工时汇总（attendance:read）都只授门店管理层，作业在员工 App「考勤管理」；
 * - 管理端按职能负责考勤：本页准入 = attendance:read ∧ 总部职能域（roleDomain: HQ）。当前总部尚无负责考勤的职能角色
 *   （未来「总部-人事」），现有总部角色（超管 / 财务）不持该码，因此页面暂无人可见；该职能落地并被授予后自动出现；
 * - 管理端不写入、不介入：本页没有补卡、复核入口；
 * - 数据范围由后端 resolveStoreScope 收口（财务等总部职能若持码，按白名单：白名单外的门店选不到也查不到）；
 * - 单店型页面：门店取顶栏「当前门店」上下文（requireStore），在顶栏或本页切店，其他运营页一并跟随。
 */
import { computed, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import {
  ATTENDANCE_RANGE_MAX_DAYS,
  ATTENDANCE_STATUS_LABELS,
  ATTENDANCE_STATUSES,
  SCHEDULE_SHIFT_LABELS,
  isAttendanceRecordPendingReview,
  type AttendanceBoardRow,
  type AttendanceRecord,
  type AttendanceStatus,
  type AttendanceSummaryItem,
  type ScheduleShiftCode,
} from "@restaurant/shared";
import { useStoreContext } from "@/modules/store/store-context";
import { attendanceApi } from "../api/attendance.api";

const { storeList, isCrossStore, storeId } = useStoreContext({ requireStore: true });

/** 日历日一律按 Asia/Shanghai 算（en-CA 输出 YYYY-MM-DD），不受浏览器时区影响 */
const DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function toDateInput(d: Date): string {
  return DATE_FMT.format(d);
}
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const fromDate = ref(toDateInput(new Date(Date.now() - 6 * 86_400_000)));
const toDate = ref(toDateInput(new Date()));
const view = ref<"summary" | "board">("summary");
const boardEmployeeId = ref("");
const boardStatus = ref<"" | AttendanceStatus>("");

const rangeDays = computed(() => {
  if (!fromDate.value || !toDate.value) return 0;
  return Math.round((Date.parse(toDate.value) - Date.parse(fromDate.value)) / 86_400_000) + 1;
});
const rangeOk = computed(
  () => rangeDays.value >= 1 && rangeDays.value <= ATTENDANCE_RANGE_MAX_DAYS,
);

const params = computed(() => ({ storeId: storeId.value, from: fromDate.value, to: toDate.value }));
const enabled = computed(() => Boolean(storeId.value) && rangeOk.value);

const summaryQuery = useQuery({
  queryKey: computed(() => ["attendance", "summary", params.value]),
  queryFn: () => attendanceApi.summary(params.value),
  enabled: computed(() => enabled.value && view.value === "summary"),
});
const boardQuery = useQuery({
  queryKey: computed(() => ["attendance", "board", params.value]),
  queryFn: () => attendanceApi.board(params.value),
  enabled: computed(() => enabled.value && view.value === "board"),
});

const summaryRows = computed<AttendanceSummaryItem[]>(() => summaryQuery.data.value?.items ?? []);
const boardRows = computed<AttendanceBoardRow[]>(() => boardQuery.data.value?.rows ?? []);

/** 看板筛选：员工选项只列本区间看板里出现过的人；状态按综合判定筛（按工号排序，稳定不跳） */
const boardEmployees = computed(() => {
  const seen = new Map<string, { label: string; no: string }>();
  for (const row of boardRows.value) {
    seen.set(row.employeeId, { label: `${row.employeeName}（${row.employeeNo}）`, no: row.employeeNo });
  }
  return [...seen.entries()]
    .sort((a, b) => a[1].no.localeCompare(b[1].no))
    .map(([id, v]) => ({ id, label: v.label }));
});
const filteredBoard = computed(() =>
  boardRows.value
    .filter((row) => !boardEmployeeId.value || row.employeeId === boardEmployeeId.value)
    .filter((row) => !boardStatus.value || row.status === boardStatus.value)
    .slice()
    .sort((a, b) =>
      a.workDate === b.workDate
        ? a.employeeName.localeCompare(b.employeeName, "zh-CN")
        : b.workDate.localeCompare(a.workDate),
    ),
);
const boardFiltered = computed(() => Boolean(boardEmployeeId.value || boardStatus.value));
function clearBoardFilters(): void {
  boardEmployeeId.value = "";
  boardStatus.value = "";
}

/** 切店 / 换区间：清掉看板筛选（避免拿着 A 店的员工去筛 B 店） */
watch([storeId, fromDate, toDate], () => {
  clearBoardFilters();
});

const activeQuery = computed(() => (view.value === "summary" ? summaryQuery : boardQuery));
const isPending = computed(() => activeQuery.value.isPending.value);
const isFetching = computed(() => activeQuery.value.isFetching.value);
const isError = computed(() => activeQuery.value.isError.value);
const errorText = computed(() => {
  const err = activeQuery.value.error.value;
  return err instanceof Error ? err.message : "请稍后重试";
});

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("zh-CN", {
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Shanghai",
  });
}

/** 12-21 周一（完整日期放 title）。按日历日取星期，不能用 +08:00 解析后的 getUTCDay（会差一天） */
function dateLabel(workDate: string): string {
  const [y, m, d] = workDate.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()] ?? "";
  return `${workDate.slice(5)} ${weekday}`;
}

function shiftText(row: AttendanceBoardRow): string {
  if (!row.shiftCode) return "未排班";
  const label = SCHEDULE_SHIFT_LABELS[row.shiftCode as ScheduleShiftCode] ?? row.shiftCode;
  return row.scheduleStartTime && row.scheduleEndTime
    ? `${label} ${row.scheduleStartTime}–${row.scheduleEndTime}`
    : label;
}

function statusClass(status: AttendanceStatus | null): string {
  switch (status) {
    case "NORMAL":
      return "border-primary/40 bg-primary/10 text-primary";
    case "LATE":
    case "EARLY_LEAVE":
    case "LATE_EARLY_LEAVE":
      return "border-amber-500/40 bg-amber-500/10 text-amber-700";
    case "MISSING":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    case "NOT_SCHEDULED":
    case "REST_DAY":
      return "border-blue-500/40 bg-blue-500/10 text-blue-700";
    default:
      return "border bg-muted text-muted-foreground";
  }
}

/** 状态副行：迟到 / 早退分钟（有记录才可能有） */
function durationHint(record: AttendanceRecord | null): string {
  if (!record) return "";
  const parts: string[] = [];
  if (record.lateMinutes > 0) parts.push(`迟到 ${record.lateMinutes} 分`);
  if (record.earlyLeaveMinutes > 0) parts.push(`早退 ${record.earlyLeaveMinutes} 分`);
  return parts.join(" · ");
}

/** 复核副行：异常记录看「待复核 / 已复核 · 姓名」（判定复用 shared，与 App 端同口径） */
function reviewHint(row: AttendanceBoardRow): { text: string; pending: boolean } | null {
  const record = row.record;
  if (!record) return null;
  if (isAttendanceRecordPendingReview(record)) return { text: "待门店复核", pending: true };
  if (record.reviewedByName) return { text: `已复核 · ${record.reviewedByName}`, pending: false };
  return null;
}

function duration(minutes: number): string {
  if (minutes <= 0) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

function countText(count: number, minutes = 0): string {
  if (count === 0) return "—";
  return minutes > 0 ? `${count} 次 · ${minutes} 分` : `${count} 次`;
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">考勤查询</h2>
      <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
        总部考勤查询（只读）：工时汇总与每日看板；补卡、复核由门店在员工 App「考勤管理」完成。
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">起始日</span>
        <input v-model="fromDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      </label>
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">至</span>
        <input v-model="toDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      </label>
      <div class="ml-auto flex items-center gap-1 rounded-md border p-0.5 text-sm" role="group" aria-label="查看口径">
        <button
          type="button"
          :aria-pressed="view === 'summary'"
          class="h-8 rounded px-3"
          :class="view === 'summary' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'"
          @click="view = 'summary'"
        >
          工时汇总
        </button>
        <button
          type="button"
          :aria-pressed="view === 'board'"
          class="h-8 rounded px-3"
          :class="view === 'board' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'"
          @click="view = 'board'"
        >
          每日看板
        </button>
      </div>
      <span v-if="enabled && isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <div v-if="view === 'board' && enabled" class="flex flex-wrap items-center gap-3 text-sm">
      <label class="flex items-center gap-2">
        <span class="text-muted-foreground">员工</span>
        <select v-model="boardEmployeeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="员工筛选">
          <option value="">全部员工</option>
          <option v-for="e in boardEmployees" :key="e.id" :value="e.id">{{ e.label }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2">
        <span class="text-muted-foreground">状态</span>
        <select v-model="boardStatus" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="状态筛选">
          <option value="">全部状态</option>
          <option v-for="s in ATTENDANCE_STATUSES" :key="s" :value="s">{{ ATTENDANCE_STATUS_LABELS[s] }}</option>
        </select>
      </label>
      <button
        v-if="boardFiltered"
        type="button"
        class="h-9 rounded-md border px-3 text-sm text-muted-foreground"
        @click="clearBoardFilters"
      >
        清空筛选
      </button>
    </div>

    <p v-if="!storeId" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      请先选择门店
    </p>
    <p
      v-else-if="!rangeOk"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
    >
      日期区间需为 1–{{ ATTENDANCE_RANGE_MAX_DAYS }} 天，且结束日期不早于起始日
    </p>
    <p v-else-if="isPending" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      加载中…
    </p>
    <div v-else-if="isError" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-destructive">
      读取失败：{{ errorText }}
      <button type="button" class="ml-2 underline" @click="activeQuery.refetch()">重试</button>
    </div>
    <p
      v-else-if="view === 'summary' && summaryRows.length === 0"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
    >
      该区间暂无考勤汇总数据
    </p>
    <p
      v-else-if="view === 'board' && boardRows.length === 0"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
    >
      该区间暂无考勤看板数据
    </p>
    <p
      v-else-if="view === 'board' && filteredBoard.length === 0"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
    >
      当前筛选下没有记录
    </p>

    <div v-else-if="view === 'summary'" class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">员工</th>
            <th class="px-3 py-2 text-right font-medium">应出勤</th>
            <th class="px-3 py-2 text-right font-medium">实出勤</th>
            <th class="px-3 py-2 text-right font-medium">迟到</th>
            <th class="px-3 py-2 text-right font-medium">早退</th>
            <th class="px-3 py-2 text-right font-medium">缺卡</th>
            <th class="px-3 py-2 text-right font-medium">未排班打卡</th>
            <th class="px-3 py-2 text-right font-medium">休息日打卡</th>
            <th class="px-3 py-2 text-right font-medium">工时</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in summaryRows" :key="row.employeeId" class="border-b last:border-b-0">
            <td class="px-3 py-2">
              <p class="font-medium">{{ row.employeeName }}</p>
              <p class="text-xs text-muted-foreground">{{ row.employeeNo }}</p>
            </td>
            <td class="px-3 py-2 text-right tabular-nums">{{ row.scheduledDays }}</td>
            <td class="px-3 py-2 text-right tabular-nums">{{ row.attendedDays }}</td>
            <td
              class="px-3 py-2 text-right tabular-nums"
              :class="row.lateCount > 0 ? 'text-amber-700' : 'text-muted-foreground'"
            >
              {{ countText(row.lateCount, row.lateMinutes) }}
            </td>
            <td
              class="px-3 py-2 text-right tabular-nums"
              :class="row.earlyLeaveCount > 0 ? 'text-amber-700' : 'text-muted-foreground'"
            >
              {{ countText(row.earlyLeaveCount, row.earlyLeaveMinutes) }}
            </td>
            <td
              class="px-3 py-2 text-right tabular-nums"
              :class="row.missingCount > 0 ? 'font-medium text-destructive' : 'text-muted-foreground'"
            >
              {{ countText(row.missingCount) }}
            </td>
            <td
              class="px-3 py-2 text-right tabular-nums"
              :class="row.notScheduledCount > 0 ? 'text-blue-700' : 'text-muted-foreground'"
            >
              {{ countText(row.notScheduledCount) }}
            </td>
            <td
              class="px-3 py-2 text-right tabular-nums"
              :class="row.restDayCount > 0 ? 'text-blue-700' : 'text-muted-foreground'"
            >
              {{ countText(row.restDayCount) }}
            </td>
            <td class="px-3 py-2 text-right tabular-nums">{{ duration(row.workedMinutes) }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">日期</th>
            <th class="px-3 py-2 font-medium">员工</th>
            <th class="px-3 py-2 font-medium">排班</th>
            <th class="px-3 py-2 font-medium">上班卡</th>
            <th class="px-3 py-2 font-medium">下班卡</th>
            <th class="px-3 py-2 font-medium">状态</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in filteredBoard"
            :key="`${row.employeeId}:${row.workDate}`"
            class="border-b last:border-b-0"
          >
            <td class="whitespace-nowrap px-3 py-2 text-xs tabular-nums" :title="row.workDate">
              {{ dateLabel(row.workDate) }}
            </td>
            <td class="px-3 py-2">
              <p class="font-medium">{{ row.employeeName }}</p>
              <p class="text-xs text-muted-foreground">{{ row.employeeNo }}</p>
            </td>
            <td class="whitespace-nowrap px-3 py-2 text-xs">{{ shiftText(row) }}</td>
            <td class="whitespace-nowrap px-3 py-2 text-xs tabular-nums">
              {{ formatTime(row.record?.clockInAt ?? null) }}
              <span
                v-if="row.record?.clockInSource === 'MANUAL'"
                class="ml-1 rounded border px-1 text-[10px] text-muted-foreground"
                >补卡</span
              >
            </td>
            <td class="whitespace-nowrap px-3 py-2 text-xs tabular-nums">
              {{ formatTime(row.record?.clockOutAt ?? null) }}
              <span
                v-if="row.record?.clockOutSource === 'MANUAL'"
                class="ml-1 rounded border px-1 text-[10px] text-muted-foreground"
                >补卡</span
              >
            </td>
            <td class="whitespace-nowrap px-3 py-2">
              <span
                v-if="row.status"
                class="inline-block rounded border px-1.5 py-0.5 text-xs"
                :class="statusClass(row.status)"
              >
                {{ ATTENDANCE_STATUS_LABELS[row.status] }}
              </span>
              <span v-else class="text-xs text-muted-foreground">—</span>
              <p v-if="durationHint(row.record)" class="mt-0.5 text-[11px] text-muted-foreground">
                {{ durationHint(row.record) }}
              </p>
              <p
                v-if="reviewHint(row)"
                class="mt-0.5 text-[11px]"
                :class="reviewHint(row)?.pending ? 'text-amber-700' : 'text-muted-foreground'"
              >
                {{ reviewHint(row)?.text }}
              </p>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>