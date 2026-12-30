import { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  ArrowRight,
  CalendarCheck,
  CheckCircle2,
  Clock,
  LogIn,
  LogOut,
  RefreshCw,
} from "lucide-react-native";
import {
  ATTENDANCE_STATUS_LABELS,
  SCHEDULE_SHIFT_HINTS,
  SCHEDULE_SHIFT_LABELS,
  resolveEffectiveSchedule,
  type AttendanceRecord,
  type AttendanceStatus,
  type ScheduleEntry,
  type ScheduleShiftCode,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { Text } from "@/components/ui/text";
import { PayrollPanel } from "@/src/modules/payroll/components/payroll-panel";
import { useSessionStore } from "@/src/core/auth/session.store";
import { InlineError } from "@/src/core/ui/inline-error";
import { HelpTip } from "@/src/core/ui/help-tip";
import { Screen } from "@/src/core/ui/screen";
import { SwipeTabBar, TabSwipeArea } from "@/src/core/ui/swipe-tabs";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { cn } from "@/lib/utils";
import { readableError } from "@/src/modules/pos/lib/format";
import { useMyProfile } from "@/src/modules/profile/api";
import { scheduleApi, scheduleKeys } from "@/src/modules/schedule/api";
import {
  MonthCalendar,
  type CalendarMarker,
} from "@/src/modules/schedule/components/month-calendar";
import {
  buildMonthGrid,
  currentMonthKey,
  formatDayTitle,
  monthKeyOf,
  todayString,
} from "@/src/modules/schedule/lib/calendar";
import { attendanceApi, attendanceKeys } from "../api";
import {
  ATTENDANCE_STATUS_STYLES,
  minutesText,
  statusHint,
  statusLabel,
  statusShortLabel,
} from "../lib/attendance-style";
import { getPunchLocation, openLocationSettings } from "../lib/geolocation";

type AttendanceTab = "clock" | "payroll";
type PunchPhase = "idle" | "locating" | "submitting";

/** 列顺序：左右滑动与顶部 Tab 共用同一顺序（向左滑 = 下一列，向右滑 = 上一列） */
const TAB_ORDER: AttendanceTab[] = ["clock", "payroll"];
const TABS: { key: AttendanceTab; label: string; accessibilityLabel: string }[] = [
  { key: "clock", label: "打卡", accessibilityLabel: "打卡，今日打卡与月度考勤" },
  { key: "payroll", label: "工资", accessibilityLabel: "工资，本人工资条" },
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** 门店时区：与服务端归属口径一致（中国无夏令时），避免手机时区不对时看错打卡时间 */
const STORE_TIME_ZONE = "Asia/Shanghai";

const clockFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: STORE_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** ISO → 门店时区 `HH:mm` */
function storeClock(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return clockFormatter.format(date);
}

/** YYYY-MM-DD → 「12月21日 周一」 */
function dateLabel(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00+08:00`);
  if (Number.isNaN(date.getTime())) return dateKey;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
}

/** 打卡失败里「需要用户去系统设置」的那一类（权限被拒 / 定位服务关闭） */
class LocationBlockedError extends Error {
  readonly needsSettings: boolean;
  constructor(message: string, needsSettings: boolean) {
    super(message);
    this.needsSettings = needsSettings;
  }
}

/**
 * 考勤（底部第 4 格）：顶部透明两列 Tab（与门店页同一套样式）切换「打卡 / 工资」，内容区左右滑动也能切换。
 *
 * 为什么合成一个 Tab：员工问的是同一件事——"我这个月的班和钱"。拆成两个一级入口会把底栏
 * 塞满低频页；合成一页、两列切换，也比从「我的」里翻两层更贴合每天上班打卡的动作。
 *
 * 打卡口径（2026-12-30 起全员默认上班）：
 * - 所有在职员工每天默认全天上班（09:30–21:30），没有休息行也按默认班次判定迟到/早退/缺卡；
 * - 只有休息行（休上午/休下午/休全天）覆盖默认班次；历史记录仍按记录快照展示；
 * - 到店 100 米内才能打卡，时间由服务端记录，员工不能改、不能自助补卡；
 * - 缺卡 = 过去日期（入职日起）没有打卡记录且不是休全天；
 * - 门店没配围栏坐标时不做距离校验，但页面明说「未配置围栏」，不假装校验通过。
 */
export function AttendanceScreen() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const authenticated = sessionStatus === "authenticated" && Boolean(user?.id);

  const [tab, setTab] = useState<AttendanceTab>("clock");
  const stepTab = useCallback(
    (direction: 1 | -1) => {
      const next = TAB_ORDER[TAB_ORDER.indexOf(tab) + direction];
      if (next) setTab(next);
    },
    [tab],
  );
  const [tick, setTick] = useState(() => Date.now());
  const [phase, setPhase] = useState<PunchPhase>("idle");
  const [punchError, setPunchError] = useState<{ message: string; needsSettings: boolean } | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  /** 仅下拉手势触发的刷新才显示顶部指示器；进入页面 / 回前台静默同步不冒下拉动效 */
  const [refreshing, setRefreshing] = useState(false);

  const today = useMemo(() => todayString(), []);
  const [month, setMonth] = useState(() => currentMonthKey());
  const [selectedDate, setSelectedDate] = useState(today);
  // 入职日期：默认上班只从入职日起推算缺卡，不把入职前 / 更早历史标成缺卡
  const profileQuery = useMyProfile();
  const hireDate = profileQuery.data?.hireDate ?? null;

  // 20 秒一跳的本地时钟：页面上的「现在」要能用，但不作为打卡时间的依据（服务端为准）
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);

  const todayQuery = useQuery({
    queryKey: attendanceKeys.today(user?.id ?? "none", today),
    queryFn: () => attendanceApi.today(),
    enabled: authenticated,
    staleTime: 30_000,
    // 打卡页停留时间长（员工提前到店等开工）：回到前台就重新拉一次今日状态
    refetchOnMount: "always",
  });

  const todayData = todayQuery.data ?? null;
  /** 服务端时间 − 本机时间：手机时间被改过时，页面仍显示真实时间 */
  const serverOffset = useMemo(() => {
    if (!todayData?.serverTime) return 0;
    const serverMs = new Date(todayData.serverTime).getTime();
    if (Number.isNaN(serverMs)) return 0;
    return serverMs - Date.now();
  }, [todayData?.serverTime]);

  const now = new Date(tick + serverOffset);

  // 本月考勤：月历 42 格区间（相邻月补齐格也有标记）
  const grid = useMemo(() => buildMonthGrid(month), [month]);
  const from = grid[0]?.date ?? `${month}-01`;
  const to = grid[grid.length - 1]?.date ?? `${month}-28`;

  const recordsQuery = useQuery({
    queryKey: attendanceKeys.records(user?.id ?? "none", from, to),
    queryFn: () => attendanceApi.records(from, to),
    enabled: authenticated,
    staleTime: 60_000,
  });

  // 排班只用于「有排班但没打卡 = 缺卡」与「排休」标记，不改排班数据
  const scheduleQuery = useQuery({
    queryKey: scheduleKeys.my(user?.id ?? "none", from, to),
    queryFn: () => scheduleApi.my(from, to),
    enabled: authenticated,
    staleTime: 60_000,
  });

  const recordByDate = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    for (const entry of recordsQuery.data?.entries ?? []) map.set(entry.workDate, entry);
    return map;
  }, [recordsQuery.data]);

  const scheduleByDate = useMemo(() => {
    const map = new Map<string, ScheduleEntry>();
    for (const entry of scheduleQuery.data?.entries ?? []) map.set(entry.workDate, entry);
    return map;
  }, [scheduleQuery.data]);

  const todayRecord = todayData?.record ?? null;
  const todaySchedule = todayData?.schedule ?? null;
  /** 今日生效排班：服务端已按默认上班口径返回；兜底同样按默认全天上班展示，不再出现「未排班」 */
  const todayEffective = useMemo(() => resolveEffectiveSchedule(todaySchedule), [todaySchedule]);
  const store = todayData?.store ?? null;
  const homeStore = todayData?.homeStore ?? null;
  const geofenceConfigured = todayData?.geofenceConfigured ?? false;
  /** 借调 / 跨店支援：打卡门店与所属门店不是同一家时，两个名字都要露出来 */
  const atOtherStore = Boolean(store && homeStore && store.id !== homeStore.id);
  const radius = todayData?.geofenceRadiusM ?? 100;

  const punchMutation = useMutation({
    mutationFn: async (kind: "CLOCK_IN" | "CLOCK_OUT") => {
      setPunchError(null);
      setNotice(null);
      setPhase("locating");
      const location = await getPunchLocation();
      if (!location.ok) {
        throw new LocationBlockedError(
          location.message,
          location.reason === "DENIED" || location.reason === "SERVICES_OFF",
        );
      }
      setPhase("submitting");
      return kind === "CLOCK_IN"
        ? attendanceApi.clockIn(location.punch)
        : attendanceApi.clockOut(location.punch);
    },
    onSuccess: (record) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const at = storeClock(record.clockInAt) ?? storeClock(record.clockOutAt) ?? "";
      setNotice(
        record.clockOutAt
          ? `已签退 ${at} · ${statusLabel(record.status)}`
          : `已签到 ${at} · ${statusLabel(record.status)}`,
      );
      void queryClient.invalidateQueries({ queryKey: attendanceKeys.all });
    },
    onError: (error) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setPunchError({
        message: readableError(error, "打卡失败，请稍后重试"),
        needsSettings: error instanceof LocationBlockedError && error.needsSettings,
      });
    },
    onSettled: () => setPhase("idle"),
  });

  // 只依赖稳定的 refetch 引用：回调引用稳定，聚焦静默同步不会随渲染重复触发
  const refetchToday = todayQuery.refetch;
  const refetchRecords = recordsQuery.refetch;
  const refetchSchedule = scheduleQuery.refetch;
  const refreshAll = useCallback(() => {
    void refetchToday();
    void refetchRecords();
    void refetchSchedule();
  }, [refetchRecords, refetchSchedule, refetchToday]);
  const pullRefresh = useCallback(() => {
    setRefreshing(true);
    void Promise.all([refetchToday(), refetchRecords(), refetchSchedule()]).finally(() =>
      setRefreshing(false),
    );
  }, [refetchRecords, refetchSchedule, refetchToday]);
  useRefreshOnFocus(refreshAll, authenticated);

  const monthStart = `${month}-01`;
  /** 缺卡起算日：入职日（若在当月内）与当月 1 号取较晚者；没有入职日时不冒然判缺卡 */
  const missingStart = hireDate && hireDate > monthStart ? hireDate : monthStart;
  const canJudgeMissing = Boolean(hireDate);

  /**
   * 某天在月历上的标记：优先真实记录；无记录时只在当前月标「休」（休全天）或「缺」（默认上班/半天休的过去日期）。
   * 相邻月补齐格只显示真实记录与休息安排，不扩散缺卡标记。
   */
  const markerFor = (date: string): CalendarMarker | null => {
    const record = recordByDate.get(date);
    if (record) {
      return {
        text: statusShortLabel(record.status),
        className: ATTENDANCE_STATUS_STYLES[record.status].marker,
      };
    }
    const entry = scheduleByDate.get(date);
    if (entry?.shiftCode === "REST_FULL") {
      return { text: "休", className: "text-muted-foreground" };
    }
    if (
      canJudgeMissing &&
      date.slice(0, 7) === month &&
      date >= missingStart &&
      date < today
    ) {
      return { text: "缺", className: ATTENDANCE_STATUS_STYLES.MISSING.marker };
    }
    return null;
  };

  /** 本月统计（只算当月真实格子）：出勤 = 有记录的天数；缺卡 = 入职日起无记录且非休全天的过去日期 */
  const monthStats = useMemo(() => {
    const counts: Record<AttendanceStatus, number> = {
      NORMAL: 0,
      LATE: 0,
      EARLY_LEAVE: 0,
      LATE_EARLY_LEAVE: 0,
      MISSING: 0,
      NOT_SCHEDULED: 0,
      REST_DAY: 0,
    };
    let present = 0;
    let missing = 0;
    for (const cell of grid) {
      if (!cell.inMonth) continue;
      const record = recordByDate.get(cell.date);
      if (record) {
        present += 1;
        counts[record.status] += 1;
        continue;
      }
      const entry = scheduleByDate.get(cell.date);
      if (
        canJudgeMissing &&
        entry?.shiftCode !== "REST_FULL" &&
        cell.date >= missingStart &&
        cell.date < today
      ) {
        missing += 1;
      }
    }
    const late = counts.LATE + counts.EARLY_LEAVE + counts.LATE_EARLY_LEAVE;
    return { present, late, missing, normal: counts.NORMAL };
  }, [grid, recordByDate, scheduleByDate, today, month, missingStart, canJudgeMissing]);

  const selectedRecord = recordByDate.get(selectedDate) ?? null;
  const selectedSchedule = scheduleByDate.get(selectedDate) ?? null;
  const selectedEffective = useMemo(
    () => resolveEffectiveSchedule(selectedSchedule),
    [selectedSchedule],
  );
  const selectedIsRestFull = selectedEffective.shiftCode === "REST_FULL";
  const selectedBeforeHire = Boolean(hireDate && selectedDate < hireDate);
  const selectedMissing =
    !selectedRecord &&
    !selectedIsRestFull &&
    !selectedBeforeHire &&
    canJudgeMissing &&
    selectedDate >= missingStart &&
    selectedDate < today;
  const loading = todayQuery.isLoading || recordsQuery.isLoading;
  const errorMessage =
    (todayQuery.isError ? readableError(todayQuery.error, "今日考勤加载失败") : null) ??
    (recordsQuery.isError ? readableError(recordsQuery.error, "考勤记录加载失败") : null);

  // 今日大按钮：动作完全由服务端 nextAction 决定，端上不自己推算
  const nextAction = todayData?.nextAction ?? "CLOCK_IN";
  // 任意门店都能打卡（借调是常态）：按钮只受「是否正在提交」影响，不再要求绑定门店
  const punchDisabled = phase !== "idle";
  const punchLabel =
    phase === "locating" ? "正在定位…" : phase === "submitting" ? "正在提交…" : null;
  /** 定位打卡口径：默认收进参数说明气泡，点按/长按小图标才展开，避免长期占用屏幕高度 */
  const punchRuleText = geofenceConfigured
    ? `任一门店 ${radius} 米范围内都能打卡（借调 / 跨店支援同样记录，归属你所在的那家门店）；时间由服务端记录，员工不可修改。`
    : "公司还没有门店配置围栏坐标，本次打卡不做距离校验（已如实记录；总部补录门店坐标后自动生效）。";

  return (
    <Screen edges={["top", "left", "right"]} className="bg-background">
      {/* 顶部透明两列 Tab：与门店页（现场/顾客/后厨）同一套样式，固定不随内容滚动 */}
      <SwipeTabBar tabs={TABS} active={tab} onChange={setTab} />

      {/* key=tab：换列时重挂载 ScrollView，回到顶部分别看各自的开头，不沿用上一列的滚动位置 */}
      <TabSwipeArea key={tab} onStep={stepTab}>
        <ScrollView
          className="flex-1 bg-background"
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 112 }}
          showsVerticalScrollIndicator={false}
          refreshControl={appRefreshControl(refreshing, pullRefresh)}
        >
          <View className="px-4 pb-8 pt-2">
          {tab === "payroll" ? (
            <>
              {/* 工资：直接复用工资模块的只读面板（与工作台「工资」二级页同一份 UI） */}
              <PayrollPanel className="mt-0" />
            </>
          ) : (
            <>
              {loading ? (
                <View className="bg-card mt-4 gap-3 rounded-3xl p-5">
                  <Skeleton className="h-5 w-32 rounded-md" />
                  <Skeleton className="h-4 w-full rounded-md" />
                  <Skeleton className="h-4 w-2/3 rounded-md" />
                  <Skeleton className="h-14 w-full rounded-2xl" />
                </View>
              ) : (
                <>
                  {/* 今日卡：真实排班 + 上下班卡 + 状态，拉不到就整块走错误态，不编造 */}
                  <View className="border-border/70 bg-card mt-4 rounded-3xl border p-5">
                    <View className="flex-row items-center gap-2">
                      <View className="bg-primary/10 h-10 w-10 items-center justify-center rounded-2xl">
                        <Icon as={CalendarCheck} size={19} className="text-primary" />
                      </View>
                      <View className="flex-1">
                        <View className="flex-row items-center gap-1">
                          <Text className="text-foreground text-[13px] font-semibold">
                            {dateLabel(todayData?.date ?? today)}
                          </Text>
                          <HelpTip
                            title="定位打卡说明"
                            text={punchRuleText}
                            accessibilityLabel="定位打卡说明，点按或长按查看"
                          />
                        </View>
                        <Text className="text-muted-foreground text-[11px]">
                          {store
                            ? atOtherStore
                              ? `打卡门店 · ${store.name}（所属 ${homeStore?.name}）`
                              : `门店 · ${store.name}`
                            : "未绑定门店（到店打卡时自动归属该门店）"}
                        </Text>
                      </View>
                      <Text className="text-foreground text-[26px] font-bold leading-8 tracking-tight">
                        {storeClock(now.toISOString())}
                      </Text>
                    </View>

                    <View className="bg-border/70 my-4 h-px" />

                    <View className="flex-row items-center justify-between">
                      <View className="flex-1">
                        <Text className="text-muted-foreground text-[11px]">今日排班</Text>
                        <Text className="text-foreground mt-0.5 text-[13px] font-semibold">
                          {SCHEDULE_SHIFT_LABELS[todayEffective.shiftCode]}
                          {todayEffective.startTime && todayEffective.endTime
                            ? ` ${todayEffective.startTime}–${todayEffective.endTime}`
                            : ""}
                        </Text>
                      </View>
                      <View className="items-end">
                        <Text className="text-muted-foreground text-[11px]">今日状态</Text>
                        <View className="mt-1 flex-row">
                          {todayRecord ? (
                            <View
                              className={cn(
                                "rounded-full px-2 py-0.5",
                                ATTENDANCE_STATUS_STYLES[todayRecord.status].chip,
                              )}
                            >
                              <Text className="text-[11px] font-semibold">
                                {statusLabel(todayRecord.status)}
                              </Text>
                            </View>
                          ) : (
                            <Text className="text-muted-foreground text-[13px] font-semibold">
                              尚未打卡
                            </Text>
                          )}
                        </View>
                      </View>
                    </View>

                    <View className="mt-4 flex-row gap-3">
                      <View className="bg-muted flex-1 rounded-2xl px-3 py-2.5">
                        <View className="flex-row items-center gap-1">
                          <Icon as={LogIn} size={12} className="text-muted-foreground" />
                          <Text className="text-muted-foreground text-[11px]">上班卡</Text>
                        </View>
                        <Text
                          className={cn(
                            "mt-1 text-[16px] font-bold",
                            todayRecord?.clockInAt ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {storeClock(todayRecord?.clockInAt ?? null) ?? "未打卡"}
                        </Text>
                      </View>
                      <View className="bg-muted flex-1 rounded-2xl px-3 py-2.5">
                        <View className="flex-row items-center gap-1">
                          <Icon as={LogOut} size={12} className="text-muted-foreground" />
                          <Text className="text-muted-foreground text-[11px]">下班卡</Text>
                        </View>
                        <Text
                          className={cn(
                            "mt-1 text-[16px] font-bold",
                            todayRecord?.clockOutAt ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {storeClock(todayRecord?.clockOutAt ?? null) ?? "未打卡"}
                        </Text>
                      </View>
                    </View>

                    {todayRecord
                      ? (() => {
                          const extra = minutesText(
                            todayRecord.lateMinutes,
                            todayRecord.earlyLeaveMinutes,
                          );
                          return extra ? (
                            <Text className="text-warning mt-2 text-[12px] font-medium">
                              {extra}
                            </Text>
                          ) : null;
                        })()
                      : null}

                    {todayEffective.shiftCode === "REST_FULL" ? (
                      <Text className="text-muted-foreground mt-2 text-[12px]">
                        {SCHEDULE_SHIFT_HINTS.REST_FULL}
                      </Text>
                    ) : null}

                    {/* 打卡动作区：并入今日卡，不再单独占卡片与图标行 */}
                    <View className="mt-4">
                      {nextAction === "DONE" ? (
                        <View className="bg-secondary h-[56px] flex-row items-center justify-center gap-2 rounded-2xl">
                          <Icon as={CheckCircle2} size={18} className="text-primary" />
                          <Text className="text-primary text-[15px] font-semibold">
                            {`今日打卡已完成 · ${statusLabel(todayRecord?.status ?? "NORMAL")}`}
                          </Text>
                        </View>
                      ) : (
                        <Button
                          size="lg"
                          className="h-[56px] w-full"
                          disabled={punchDisabled}
                          accessibilityLabel={nextAction === "CLOCK_IN" ? "到店签到" : "下班签退"}
                          onPress={() =>
                            punchMutation.mutate(nextAction === "CLOCK_IN" ? "CLOCK_IN" : "CLOCK_OUT")
                          }
                        >
                          <Icon
                            as={nextAction === "CLOCK_IN" ? LogIn : LogOut}
                            size={18}
                            className="text-primary-foreground"
                          />
                          <Text className="text-primary-foreground text-[16px] font-semibold">
                            {punchLabel ?? (nextAction === "CLOCK_IN" ? "到店签到" : "下班签退")}
                          </Text>
                        </Button>
                      )}

                      {notice ? (
                        <View className="bg-secondary mt-3 flex-row items-center gap-2 rounded-xl px-3 py-2">
                          <Icon as={CheckCircle2} size={14} className="text-primary" />
                          <Text className="text-primary flex-1 text-[12px] font-medium">
                            {notice}
                          </Text>
                        </View>
                      ) : null}

                      <InlineError message={punchError?.message ?? null} />

                      {punchError?.needsSettings ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="mt-3 self-start"
                          onPress={openLocationSettings}
                        >
                          <Icon as={ArrowRight} size={14} className="text-foreground" />
                          <Text>去系统设置开启定位</Text>
                        </Button>
                      ) : null}
                    </View>
                  </View>
                </>
              )}

              {errorMessage ? (
                <View className="mt-3">
                  <InlineError message={errorMessage} className="mt-0" />
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3 self-start"
                    onPress={refreshAll}
                  >
                    <Icon as={RefreshCw} size={14} className="text-foreground" />
                    <Text>重试</Text>
                  </Button>
                </View>
              ) : null}

              {/* 本月考勤：月历 + 图例 + 统计 + 选中日详情 */}
              <View className="mt-5 flex-row items-baseline justify-between px-1">
                <Text className="text-foreground text-[15px] font-bold">本月考勤</Text>
                <Text className="text-muted-foreground text-[11px]">
                  出勤 {monthStats.present} 天 · 迟到/早退 {monthStats.late} 次 · 缺卡{" "}
                  {monthStats.missing} 天
                </Text>
              </View>

              <View className="mt-2">
                <MonthCalendar
                  month={month}
                  selectedDate={selectedDate}
                  today={today}
                  onSelectDate={(date) => {
                    setSelectedDate(date);
                    const cellMonth = monthKeyOf(date);
                    if (cellMonth !== month) setMonth(cellMonth);
                  }}
                  onChangeMonth={(next) => {
                    setMonth(next);
                    if (monthKeyOf(selectedDate) !== next) {
                      setSelectedDate(monthKeyOf(today) === next ? today : `${next}-01`);
                    }
                  }}
                  markerFor={markerFor}
                />
              </View>

              {/* 图例：状态口径与后端一致，避免"这颜色是什么意思" */}
              <View className="mt-2 flex-row flex-wrap items-center gap-2 px-1">
                {(
                  [
                    "NORMAL",
                    "LATE",
                    "EARLY_LEAVE",
                    "MISSING",
                  ] as AttendanceStatus[]
                ).map((status) => (
                  <View
                    key={status}
                    className={cn(
                      "rounded-full px-2 py-0.5",
                      ATTENDANCE_STATUS_STYLES[status].chip,
                    )}
                  >
                    <Text className="text-[11px] font-semibold">
                      {ATTENDANCE_STATUS_LABELS[status]}
                    </Text>
                  </View>
                ))}
              </View>

              {/* 选中日详情 */}
              <View className="border-border/70 bg-card mt-3 rounded-3xl border p-4">
                <Text className="text-muted-foreground text-[12px] font-medium">
                  {formatDayTitle(selectedDate)}
                  {selectedDate === today ? " · 今天" : ""}
                </Text>

                {selectedRecord ? (
                  <>
                    <View className="mt-2.5 flex-row items-center gap-3">
                      <View
                        className={cn(
                          "h-12 w-12 items-center justify-center rounded-2xl",
                          ATTENDANCE_STATUS_STYLES[selectedRecord.status].chip,
                        )}
                      >
                        <Text className="text-[13px] font-bold">
                          {statusShortLabel(selectedRecord.status)}
                        </Text>
                      </View>
                      <View className="flex-1">
                        <Text className="text-foreground text-[15px] font-bold">
                          {statusLabel(selectedRecord.status)}
                        </Text>
                        <Text className="text-muted-foreground mt-0.5 text-[12px]">
                          {statusHint(selectedRecord.status)}
                        </Text>
                      </View>
                    </View>

                    <View className="bg-border/70 my-3 h-px" />

                    <View className="flex-row justify-between">
                      <View>
                        <Text className="text-muted-foreground text-[11px]">上班卡</Text>
                        <Text className="text-foreground mt-0.5 text-[13px] font-semibold">
                          {storeClock(selectedRecord.clockInAt) ?? "未打卡"}
                        </Text>
                      </View>
                      <View className="items-center">
                        <Text className="text-muted-foreground text-[11px]">下班卡</Text>
                        <Text className="text-foreground mt-0.5 text-[13px] font-semibold">
                          {storeClock(selectedRecord.clockOutAt) ?? "未打卡"}
                        </Text>
                      </View>
                      <View className="items-end">
                        <Text className="text-muted-foreground text-[11px]">排班</Text>
                        <Text className="text-foreground mt-0.5 text-[13px] font-semibold">
                          {selectedRecord.scheduleShiftCode
                            ? SCHEDULE_SHIFT_LABELS[
                                selectedRecord.scheduleShiftCode as ScheduleShiftCode
                              ]
                            : "—"}
                        </Text>
                      </View>
                    </View>

                    {minutesText(selectedRecord.lateMinutes, selectedRecord.earlyLeaveMinutes) ? (
                      <Text className="text-warning mt-2 text-[12px] font-medium">
                        {minutesText(selectedRecord.lateMinutes, selectedRecord.earlyLeaveMinutes)}
                      </Text>
                    ) : null}

                    <Text className="text-muted-foreground mt-3 text-[11px] leading-4">
                      打卡门店 {selectedRecord.storeName || "—"}；距门店{" "}
                      {selectedRecord.clockInDistance === null
                        ? "—（未做距离校验）"
                        : `${selectedRecord.clockInDistance} 米`}
                      ；记录以服务端时间为准。
                    </Text>
                  </>
                ) : (
                  <View className="mt-2.5 flex-row items-center gap-3">
                    <View className="bg-muted h-12 w-12 items-center justify-center rounded-2xl">
                      <Icon as={Clock} size={20} className="text-muted-foreground" />
                    </View>
                    <View className="flex-1">
                      <Text className="text-foreground text-[15px] font-semibold">
                        {selectedIsRestFull
                          ? "当天休息 · 无需打卡"
                          : selectedBeforeHire
                            ? "尚未入职"
                            : selectedMissing
                              ? "缺卡 · 当天没有打卡记录"
                              : selectedDate > today
                                ? "当天尚未到"
                                : "当天尚未打卡"}
                      </Text>
                      <Text className="text-muted-foreground mt-0.5 text-[12px] leading-4">
                        {selectedIsRestFull
                          ? SCHEDULE_SHIFT_HINTS.REST_FULL
                          : selectedBeforeHire
                            ? `入职日期 ${hireDate}，此前无需考勤`
                            : selectedDate > today
                              ? `默认安排 ${SCHEDULE_SHIFT_LABELS[selectedEffective.shiftCode]}${
                                  selectedEffective.startTime && selectedEffective.endTime
                                    ? ` ${selectedEffective.startTime}–${selectedEffective.endTime}`
                                    : ""
                                }`
                              : `${SCHEDULE_SHIFT_LABELS[selectedEffective.shiftCode]} ${
                                  selectedEffective.startTime && selectedEffective.endTime
                                    ? `${selectedEffective.startTime}–${selectedEffective.endTime}`
                                    : ""
                                }${
                                  selectedMissing
                                    ? "；如实际出勤请找店长核对（App 不能自助补卡）"
                                    : "；到店后请打卡"
                                }`}
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            </>
          )}
          </View>
        </ScrollView>
      </TabSwipeArea>
    </Screen>
  );
}
