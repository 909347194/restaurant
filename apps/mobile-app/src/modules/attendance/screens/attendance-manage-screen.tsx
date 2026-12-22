import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, ShieldAlert } from "lucide-react-native";
import {
  PERMISSIONS,
  isAttendanceRecordPendingReview,
  type AttendanceBoardRow,
  type AttendanceSummaryItem,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { hasPermission } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { cn } from "@/lib/utils";
import { readableError } from "@/src/modules/pos/lib/format";
import { useStoreName } from "@/src/modules/profile/api";
import { formatDayTitle, todayString } from "@/src/modules/schedule/lib/calendar";
import { attendanceApi, attendanceKeys } from "../api";
import { PatchSheet } from "../components/patch-sheet";
import { ATTENDANCE_STATUS_STYLES, minutesText, statusLabel } from "../lib/attendance-style";
import {
  DEFAULT_MANAGE_RANGE,
  MANAGE_RANGE_OPTIONS,
  PATCH_MODE_LABELS,
  formatClock,
  groupBoardRows,
  patchCapability,
  pendingStatusLabel,
  resolveManageRange,
  shiftRangeText,
  workedDurationText,
  type ManageRangeKey,
} from "../lib/attendance-manage";

type ManageView = "summary" | "board";

const VIEW_OPTIONS: readonly { key: ManageView; label: string }[] = [
  { key: "summary", label: "工时汇总" },
  { key: "board", label: "每日看板" },
];

interface Notice {
  text: string;
  tone: "ok" | "error";
}

/**
 * 考勤管理（门店视角：attendance:read 看板 / 工时汇总 + attendance:manage 补卡 / 复核 —— 店长 / 经理 / 厨师长，副厨师长继承；
 * 总部当前不持考勤权限，管理端「考勤查询」页按职能授权，待未来总部人事职能落地）。
 *
 * 职责边界：App 考勤 Tab 永远是「本人打卡 + 月历」；这一页是从工作台进来的管理者视角，
 * 看的是本店员工的区间考勤——「工时汇总」（谁迟到了几次、缺卡几次、干了多少小时）与
 * 「每日看板」（按人逐日状态、补卡、复核）。数据范围由后端按登录者收口（非本店 403），
 * 前端只用 attendance:manage 做入口与页面的显隐，不把它当安全边界。
 */
export function AttendanceManageScreen() {
  const user = useSessionStore((state) => state.user);
  const storeId = user?.storeId ?? null;
  const storeName = useStoreName(storeId);
  const allowed = hasPermission(user, PERMISSIONS.ATTENDANCE_MANAGE) && Boolean(storeId);
  const queryClient = useQueryClient();
  const today = todayString();

  const [rangeKey, setRangeKey] = useState<ManageRangeKey>(DEFAULT_MANAGE_RANGE);
  const [view, setView] = useState<ManageView>("summary");
  const [patchRow, setPatchRow] = useState<AttendanceBoardRow | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const range = useMemo(() => resolveManageRange(rangeKey), [rangeKey]);

  // 提示条 2.5 秒自动消失（与排班管理页「已保存 N 项」同节奏）
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  const boardQuery = useQuery({
    queryKey: attendanceKeys.manageBoard(storeId ?? "", range.from, range.to),
    queryFn: () => attendanceApi.manageBoard(storeId as string, range.from, range.to),
    enabled: allowed,
  });

  const summaryQuery = useQuery({
    queryKey: attendanceKeys.manageSummary(storeId ?? "", range.from, range.to),
    queryFn: () => attendanceApi.manageSummary(storeId as string, range.from, range.to),
    enabled: allowed,
  });

  const reviewMutation = useMutation({
    mutationFn: (vars: { recordId: string; employeeName: string }) =>
      attendanceApi.manageReview({ recordId: vars.recordId }),
    onSuccess: (record, vars) => {
      void queryClient.invalidateQueries({ queryKey: attendanceKeys.all });
      setNotice({
        text: `已复核：${vars.employeeName} ${record.workDate}`,
        tone: "ok",
      });
    },
    onError: (error) =>
      setNotice({ text: readableError(error, "复核失败，请稍后重试"), tone: "error" }),
  });

  const groups = useMemo(
    () => groupBoardRows(boardQuery.data?.rows ?? []),
    [boardQuery.data?.rows],
  );

  // ---- 无权 / 非门店账号：如实说明，不渲染空看板 ----
  if (!allowed) {
    return (
      <Screen>
        <ScreenHeader title="考勤管理" description="本店员工考勤看板、补卡与复核" />
        <View className="px-4">
          <View className="border-border/70 bg-card items-center rounded-3xl border px-5 py-8">
            <View className="bg-muted h-14 w-14 items-center justify-center rounded-2xl">
              <Icon as={ShieldAlert} size={24} className="text-muted-foreground" />
            </View>
            <Text className="text-foreground mt-3 text-[16px] font-bold">
              {storeId ? "没有考勤管理权限" : "当前账号未绑定门店"}
            </Text>
            <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
              {storeId
                ? "考勤管理（补卡 / 复核 / 工时统计）默认由店长负责。你自己的打卡与月历在「考勤」页查看。"
                : "总部账号不参与单店考勤管理；请用门店店长账号进入。"}
            </Text>
          </View>
        </View>
      </Screen>
    );
  }

  const activeQuery = view === "board" ? boardQuery : summaryQuery;
  const errorMessage = activeQuery.isError
    ? readableError(activeQuery.error, "考勤数据加载失败")
    : null;
  const refreshing = summaryQuery.isRefetching || boardQuery.isRefetching;
  const summaryItems = summaryQuery.data?.items ?? [];

  const confirmReview = (row: AttendanceBoardRow) => {
    const record = row.record;
    if (!record || reviewMutation.isPending) return;
    Alert.alert(
      "复核异常记录",
      `${row.employeeName} · ${formatDayTitle(row.workDate)}：确认已核实这条异常记录？复核只做标记，不改打卡时间；要改时间请用「补卡」。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "确认复核",
          onPress: () =>
            reviewMutation.mutate({ recordId: record.id, employeeName: row.employeeName }),
        },
      ],
    );
  };

  const patchTargetMode = patchRow ? patchCapability(patchRow, today) : null;

  const handlePatched = (workDate: string) => {
    const employeeName = patchRow?.employeeName ?? "";
    setPatchRow(null);
    void queryClient.invalidateQueries({ queryKey: attendanceKeys.all });
    setNotice({ text: `已补卡：${employeeName} ${workDate}`.trim(), tone: "ok" });
  };

  return (
    <Screen edges={["top", "left", "right", "bottom"]}>
      <ScreenHeader
        title="考勤管理"
        description={`${storeName} · ${range.from} 至 ${range.to}`}
        right={
          activeQuery.isFetching && !activeQuery.isLoading ? (
            <Text className="text-muted-foreground text-[11px]">刷新中…</Text>
          ) : undefined
        }
      />

      <View className="flex-1">
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                void boardQuery.refetch();
                void summaryQuery.refetch();
              }}
              tintColor="#677383"
            />
          }
        >
          {/* 区间快捷：手机上一秒切换才是刚需，不做日期选择器（后端上限 62 天） */}
          <View className="mb-3 flex-row gap-1.5 px-0.5">
            {MANAGE_RANGE_OPTIONS.map((option) => {
              const active = option.key === rangeKey;
              return (
                <Pressable
                  key={option.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setRangeKey(option.key)}
                  className={cn(
                    "flex-1 items-center rounded-full py-2",
                    active ? "bg-primary" : "bg-muted",
                  )}
                >
                  <Text
                    className={cn(
                      "text-[11px] font-semibold",
                      active ? "text-primary-foreground" : "text-muted-foreground",
                    )}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* 汇总 / 看板 切换 */}
          <View className="bg-muted mb-3 flex-row rounded-full p-1">
            {VIEW_OPTIONS.map((option) => {
              const active = option.key === view;
              return (
                <Pressable
                  key={option.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setView(option.key)}
                  className={cn("flex-1 items-center rounded-full py-1.5", active ? "bg-card" : "")}
                >
                  <Text
                    className={cn(
                      "text-[13px] font-semibold",
                      active ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {notice ? (
            <View
              className={cn(
                "mb-3 rounded-2xl px-4 py-2.5",
                notice.tone === "ok" ? "bg-secondary" : "bg-destructive/10",
              )}
            >
              <Text
                className={cn(
                  "text-[13px] font-medium",
                  notice.tone === "ok" ? "text-primary" : "text-destructive",
                )}
              >
                {notice.text}
              </Text>
            </View>
          ) : null}

          {activeQuery.isLoading ? <LoadingState label="正在加载本店考勤…" /> : null}

          {errorMessage ? (
            <View>
              <InlineError message={errorMessage} className="mt-0" />
              <Button
                variant="outline"
                size="sm"
                className="mt-3 self-start"
                onPress={() => {
                  void boardQuery.refetch();
                  void summaryQuery.refetch();
                }}
              >
                <Icon as={RefreshCw} size={14} className="text-foreground" />
                <Text>重试</Text>
              </Button>
            </View>
          ) : null}

          {view === "summary" && !summaryQuery.isLoading && !summaryQuery.isError ? (
            summaryItems.length === 0 ? (
              <EmptyCard text="这段时间内没有本店员工的排班或打卡记录。可切到「本月」再看。" />
            ) : (
              <>
                <View className="mt-1 mb-2 flex-row items-center justify-between px-1">
                  <Text className="text-foreground text-[15px] font-bold">工时与异常汇总</Text>
                  <Text className="text-muted-foreground text-[12px]">
                    {summaryItems.length} 人 · 按人统计
                  </Text>
                </View>
                {summaryItems.map((item) => (
                  <SummaryCard key={item.employeeId} item={item} />
                ))}
                <Text className="text-muted-foreground mt-1 px-1 text-[11px] leading-4">
                  口径：迟到 / 早退按班次时间算次数与分钟；缺卡 =
                  当天有排班且班次已过仍缺卡；工时按已配对的上、下班卡累计。
                </Text>
              </>
            )
          ) : null}

          {view === "board" && !boardQuery.isLoading && !boardQuery.isError ? (
            groups.length === 0 ? (
              <EmptyCard text="这段时间内没有排班或打卡记录。可切到「本月」再看。" />
            ) : (
              <>
                <Text className="text-muted-foreground mb-2 px-1 text-[11px] leading-4">
                  只列出有排班或有打卡的日期；「补卡」给缺失的卡补时间并写原因，「复核」确认未排班打卡
                  / 休息日打卡 / 缺卡等异常记录。
                </Text>
                {groups.map((group) => (
                  <View
                    key={group.employeeId}
                    className="border-border/70 bg-card mb-3 overflow-hidden rounded-3xl border"
                  >
                    <View className="flex-row items-center justify-between px-4 py-3">
                      <View className="flex-row items-center gap-2.5">
                        <View className="bg-muted h-9 w-9 items-center justify-center rounded-full">
                          <Text className="text-foreground text-[14px] font-bold">
                            {group.employeeName.slice(0, 1)}
                          </Text>
                        </View>
                        <View>
                          <Text className="text-foreground text-[15px] font-bold">
                            {group.employeeName}
                          </Text>
                          {group.employeeNo ? (
                            <Text className="text-muted-foreground text-[11px]">
                              工号 {group.employeeNo}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                      <Text className="text-muted-foreground text-[12px]">
                        {group.rows.length} 天
                      </Text>
                    </View>
                    {group.rows.map((row, index) => (
                      <BoardRow
                        key={row.workDate}
                        row={row}
                        today={today}
                        first={index === 0}
                        reviewing={
                          reviewMutation.isPending &&
                          reviewMutation.variables?.recordId === row.record?.id
                        }
                        reviewDisabled={reviewMutation.isPending}
                        onPatch={() => setPatchRow(row)}
                        onReview={() => confirmReview(row)}
                      />
                    ))}
                  </View>
                ))}
              </>
            )
          ) : null}
        </ScrollView>

        <PatchSheet
          row={patchRow}
          mode={patchTargetMode}
          onClose={() => setPatchRow(null)}
          onDone={(record) => handlePatched(record.workDate)}
        />
      </View>
    </Screen>
  );
}

function EmptyCard({ text }: { text: string }) {
  return (
    <View className="border-border/70 bg-card rounded-3xl border px-4 py-8">
      <Text className="text-muted-foreground text-center text-[13px] leading-5">{text}</Text>
    </View>
  );
}

function SummaryCard({ item }: { item: AttendanceSummaryItem }) {
  const lateText = item.lateCount === 0 ? "0 次" : `${item.lateCount} 次 · ${item.lateMinutes} 分`;
  const earlyText =
    item.earlyLeaveCount === 0
      ? "0 次"
      : `${item.earlyLeaveCount} 次 · ${item.earlyLeaveMinutes} 分`;
  const unpaired = item.notScheduledCount > 0 || item.restDayCount > 0;
  return (
    <View className="border-border/70 bg-card mb-3 rounded-3xl border px-4 py-3.5">
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center gap-2.5">
          <View className="bg-muted h-9 w-9 items-center justify-center rounded-full">
            <Text className="text-foreground text-[14px] font-bold">
              {item.employeeName.slice(0, 1)}
            </Text>
          </View>
          <View>
            <Text className="text-foreground text-[15px] font-bold">{item.employeeName}</Text>
            {item.employeeNo ? (
              <Text className="text-muted-foreground text-[11px]">工号 {item.employeeNo}</Text>
            ) : null}
          </View>
        </View>
        <View className="items-end">
          <Text className="text-muted-foreground text-[11px]">累计工时</Text>
          <Text className="text-foreground text-[14px] font-bold">
            {workedDurationText(item.workedMinutes)}
          </Text>
        </View>
      </View>

      <View className="mt-3 flex-row">
        <Metric label="应出勤" value={`${item.scheduledDays} 天`} />
        <Metric
          label="实出勤"
          value={`${item.attendedDays} 天`}
          tone={item.attendedDays < item.scheduledDays ? "warn" : undefined}
        />
        <Metric
          label="缺卡"
          value={`${item.missingCount} 次`}
          tone={item.missingCount > 0 ? "error" : undefined}
        />
      </View>
      <View className="mt-2.5 flex-row">
        <Metric label="迟到" value={lateText} tone={item.lateCount > 0 ? "warn" : undefined} />
        <Metric
          label="早退"
          value={earlyText}
          tone={item.earlyLeaveCount > 0 ? "warn" : undefined}
        />
        <Metric
          label="未排班/休息日打卡"
          value={`${item.notScheduledCount + item.restDayCount} 次`}
          tone={unpaired ? "warn" : undefined}
        />
      </View>
    </View>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "warn" | "error" }) {
  return (
    <View className="flex-1">
      <Text className="text-muted-foreground text-[11px]">{label}</Text>
      <Text
        className={cn(
          "mt-0.5 text-[14px] font-semibold",
          tone === "error"
            ? "text-destructive"
            : tone === "warn"
              ? "text-warning"
              : "text-foreground",
        )}
      >
        {value}
      </Text>
    </View>
  );
}

function BoardRow({
  row,
  today,
  first,
  reviewing,
  reviewDisabled,
  onPatch,
  onReview,
}: {
  row: AttendanceBoardRow;
  today: string;
  first: boolean;
  reviewing: boolean;
  reviewDisabled: boolean;
  onPatch: () => void;
  onReview: () => void;
}) {
  const record = row.record;
  const status = row.status;
  const mode = patchCapability(row, today);
  const pendingReview = record ? isAttendanceRecordPendingReview(record) : false;
  const patched = Boolean(record?.patchedAt);
  const reviewed = Boolean(record?.reviewedAt);
  const minutes = record ? minutesText(record.lateMinutes, record.earlyLeaveMinutes) : null;
  const patchNote = patched
    ? `已补卡（${record?.patchedByName ?? "管理端"}）${record?.patchReason ? `：${record.patchReason}` : ""}`
    : null;
  const reviewNote = reviewed ? `已复核（${record?.reviewedByName ?? "管理端"}）` : null;
  const notes = [patchNote, reviewNote].filter(Boolean).join(" · ");

  return (
    <View className={cn("px-4 py-3", first ? "" : "border-border/60 border-t")}>
      <View className="flex-row items-center justify-between">
        <View className="flex-1">
          <Text className="text-foreground text-[13px] font-semibold">
            {formatDayTitle(row.workDate)}
            {row.workDate === today ? " · 今天" : ""}
          </Text>
          <Text className="text-muted-foreground mt-0.5 text-[11px]">
            班次 {shiftRangeText(row)}
          </Text>
        </View>
        {status ? (
          <View className={cn("rounded-full px-2.5 py-1", ATTENDANCE_STATUS_STYLES[status].chip)}>
            <Text className="text-[11px] font-semibold">{statusLabel(status)}</Text>
          </View>
        ) : (
          <View className="bg-muted rounded-full px-2.5 py-1">
            <Text className="text-muted-foreground text-[11px] font-semibold">
              {pendingStatusLabel(row, today)}
            </Text>
          </View>
        )}
      </View>

      <View className="mt-2 flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <Text className="text-foreground text-[12px]">
          上班 {formatClock(record?.clockInAt)} · 下班 {formatClock(record?.clockOutAt)}
        </Text>
        {minutes ? <Text className="text-warning text-[12px] font-medium">{minutes}</Text> : null}
      </View>

      {notes ? (
        <Text className="text-muted-foreground mt-1 text-[11px] leading-4">{notes}</Text>
      ) : null}

      {mode || pendingReview ? (
        <View className="mt-2.5 flex-row items-center gap-2">
          {mode ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${PATCH_MODE_LABELS[mode]} ${row.employeeName} ${row.workDate}`}
              onPress={onPatch}
              className="border-border bg-background rounded-full border px-3.5 py-1.5 active:opacity-80"
            >
              <Text className="text-foreground text-[12px] font-semibold">
                {PATCH_MODE_LABELS[mode]}
              </Text>
            </Pressable>
          ) : null}
          {pendingReview && record ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`复核 ${row.employeeName} ${row.workDate}`}
              disabled={reviewDisabled}
              onPress={onReview}
              className="bg-primary rounded-full px-3.5 py-1.5 active:opacity-80"
            >
              <Text className="text-primary-foreground text-[12px] font-semibold">
                {reviewing ? "复核中…" : "复核"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
