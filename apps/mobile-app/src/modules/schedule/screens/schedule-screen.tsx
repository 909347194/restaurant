import { useMemo, useState } from "react";
import { View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { CalendarOff, Clock3, RefreshCw } from "lucide-react-native";
import {
  SCHEDULE_SHIFT_HINTS,
  type ScheduleEntry,
  type ScheduleShiftCode,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { scheduleApi, scheduleKeys } from "../api";
import { MonthCalendar, type CalendarMarker } from "../components/month-calendar";
import {
  buildMonthGrid,
  currentMonthKey,
  formatDayTitle,
  monthKeyOf,
  todayString,
} from "../lib/calendar";
import { SHIFT_OPTIONS, SHIFT_STYLES, shiftLabel, shiftShortLabel } from "../lib/shift-style";

/**
 * 我的排班（员工本人视角，只读）。
 *
 * 版式：月历（上班/休上午/休下午/休全天 的短标 班/休上/休下/休 直接标在日期下面，一眼看整月）
 * + 选中日详情卡 + 班次图例。
 * 数据：GET /schedules/my?from=&to=（服务端只按当前登录者查）。查询区间取月历 42 格的起止，
 * 相邻月补齐的格子也能看到班次，翻月时不会出现"边上几天突然没标记"。
 * 没有排班的日期显示「未排班」，不造默认班次；休息日显示「休」。
 */
export function ScheduleScreen() {
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const today = useMemo(() => todayString(), []);

  const [month, setMonth] = useState(() => currentMonthKey());
  const [selectedDate, setSelectedDate] = useState(today);

  // 查询区间 = 当前月历 42 格首尾日期（≤ 62 天上限）
  const grid = useMemo(() => buildMonthGrid(month), [month]);
  const from = grid[0]?.date ?? `${month}-01`;
  const to = grid[grid.length - 1]?.date ?? `${month}-28`;

  const scheduleQuery = useQuery({
    queryKey: scheduleKeys.my(user?.id ?? "none", from, to),
    queryFn: () => scheduleApi.my(from, to),
    enabled: sessionStatus === "authenticated" && Boolean(user?.id),
    staleTime: 60_000,
  });
  useRefreshOnFocus(scheduleQuery.refetch, Boolean(user?.id));


  useRefreshOnFocus(scheduleQuery.refetch, Boolean(user?.id));

  /** 日期 → 排班行 */
  const entryByDate = useMemo(() => {
    const map = new Map<string, ScheduleEntry>();
    for (const entry of scheduleQuery.data?.entries ?? []) map.set(entry.workDate, entry);
    return map;
  }, [scheduleQuery.data]);

  const markerFor = (date: string): CalendarMarker | null => {
    const entry = entryByDate.get(date);
    if (!entry) return null;
    const code = entry.shiftCode as ScheduleShiftCode;
    return { text: shiftShortLabel(code), className: SHIFT_STYLES[code].marker };
  };

  /**
   * 本月（不含补齐格）上班/休息统计：
   * 上班天数 = 当天有任何在岗的排班（上班 / 休上午 / 休下午）；休息天数按粒度累加
   * （休全天 = 1，休上午 / 休下午 = 0.5），例如「上班 22 天 · 休 4.5 天」。
   */
  const monthStats = useMemo(() => {
    let workDays = 0;
    let restDays = 0;
    for (const cell of grid) {
      if (!cell.inMonth) continue;
      const entry = entryByDate.get(cell.date);
      if (!entry) continue;
      if (entry.shiftCode === "REST_FULL") {
        restDays += 1;
      } else {
        workDays += 1;
        if (entry.shiftCode === "REST_AM" || entry.shiftCode === "REST_PM") restDays += 0.5;
      }
    }
    return { workDays, restDays };
  }, [grid, entryByDate]);

  const selectedEntry = entryByDate.get(selectedDate) ?? null;
  const selectedShift = selectedEntry ? (selectedEntry.shiftCode as ScheduleShiftCode) : null;
  const errorMessage = scheduleQuery.isError
    ? readableError(scheduleQuery.error, "排班加载失败")
    : null;

  return (
    <ScreenScroll
      refreshControl={appRefreshControl(scheduleQuery.isRefetching, () => void scheduleQuery.refetch())}
    >
      <ScreenHeader title="我的排班" description="本月班次与休息日 · 由店长或厨师长安排" />

      {/* 班次图例 + 本月统计（放不下就换行，不挤压日历） */}
      <View className="mb-3 gap-2 px-1">
        <View className="flex-row flex-wrap items-center gap-2">
          {SHIFT_OPTIONS.map((code) => (
            <View key={code} className={`rounded-full px-2 py-0.5 ${SHIFT_STYLES[code].chip}`}>
              <Text className={`text-[11px] font-semibold ${SHIFT_STYLES[code].marker}`}>
                {shiftLabel(code)}
              </Text>
            </View>
          ))}
        </View>
        {!scheduleQuery.isLoading && !errorMessage ? (
          <Text className="text-muted-foreground text-[12px]">
            本月 上班 {monthStats.workDays} 天 · 休{" "}
            {Number.isInteger(monthStats.restDays)
              ? monthStats.restDays
              : monthStats.restDays.toFixed(1)}{" "}
            天
          </Text>
        ) : null}
      </View>

      <MonthCalendar
        month={month}
        selectedDate={selectedDate}
        today={today}
        onSelectDate={(date) => {
          setSelectedDate(date);
          // 点到相邻月补齐格：顺便翻到那个月，避免"点了边上日期但日历不动"
          const cellMonth = monthKeyOf(date);
          if (cellMonth !== month) setMonth(cellMonth);
        }}
        onChangeMonth={(next) => {
          setMonth(next);
          // 翻月后选中日若不在新月份里，默认选新月份的今天/1 号，详情卡不悬空
          const nextSelected = monthKeyOf(today) === next ? today : `${next}-01`;
          if (monthKeyOf(selectedDate) !== next) setSelectedDate(nextSelected);
        }}
        markerFor={markerFor}
      />

      {scheduleQuery.isLoading ? <LoadingState label="正在加载排班…" /> : null}

      {errorMessage ? (
        <View className="mt-3">
          <InlineError message={errorMessage} className="mt-0" />
          <Button
            variant="outline"
            size="sm"
            className="mt-3 self-start"
            onPress={() => void scheduleQuery.refetch()}
          >
            <Icon as={RefreshCw} size={14} className="text-foreground" />
            <Text>重试</Text>
          </Button>
        </View>
      ) : null}

      {/* 选中日详情卡 */}
      {!scheduleQuery.isLoading && !errorMessage ? (
        <View className="border-border/70 bg-card mt-3 rounded-3xl border p-4">
          <Text className="text-muted-foreground text-[12px] font-medium">
            {formatDayTitle(selectedDate)}
            {selectedDate === today ? " · 今天" : ""}
          </Text>

          {selectedShift && selectedEntry ? (
            <>
              <View className="mt-2.5 flex-row items-center gap-3">
                <View
                  className={`h-12 w-12 items-center justify-center rounded-2xl ${SHIFT_STYLES[selectedShift].tint}`}
                >
                  <Text className={`text-[18px] font-bold ${SHIFT_STYLES[selectedShift].marker}`}>
                    {shiftShortLabel(selectedShift)}
                  </Text>
                </View>
                <View className="flex-1">
                  <Text className="text-foreground text-[17px] font-bold">
                    {shiftLabel(selectedShift)}
                  </Text>
                  {selectedShift === "REST_FULL" ? (
                    <Text className="text-muted-foreground mt-0.5 text-[13px]">
                      {SCHEDULE_SHIFT_HINTS.REST_FULL}
                    </Text>
                  ) : (
                    <>
                      <View className="mt-0.5 flex-row items-center gap-1.5">
                        <Icon as={Clock3} size={13} className="text-muted-foreground" />
                        <Text className="text-muted-foreground text-[13px]">
                          {selectedEntry.startTime} – {selectedEntry.endTime}
                        </Text>
                      </View>
                      <Text className="text-muted-foreground mt-0.5 text-[12px]">
                        {SCHEDULE_SHIFT_HINTS[selectedShift]}
                      </Text>
                    </>
                  )}
                </View>
              </View>
              {selectedEntry.note ? (
                <View className="bg-muted mt-3 rounded-xl px-3 py-2">
                  <Text className="text-foreground text-[13px] leading-5">
                    备注：{selectedEntry.note}
                  </Text>
                </View>
              ) : null}
              {selectedEntry.updatedByName ? (
                <Text className="text-muted-foreground mt-3 text-[11px]">
                  由 {selectedEntry.updatedByName} 安排
                </Text>
              ) : null}
            </>
          ) : (
            <View className="mt-2.5 flex-row items-center gap-3">
              <View className="bg-muted h-12 w-12 items-center justify-center rounded-2xl">
                <Icon as={CalendarOff} size={20} className="text-muted-foreground" />
              </View>
              <View className="flex-1">
                <Text className="text-foreground text-[15px] font-semibold">当天未排班</Text>
                <Text className="text-muted-foreground mt-0.5 text-[12px] leading-4">
                  如需安排上班或休息，请联系店长或厨师长
                </Text>
              </View>
            </View>
          )}
        </View>
      ) : null}
    </ScreenScroll>
  );
}
