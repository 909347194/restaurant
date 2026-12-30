import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Info, RefreshCw, Settings2, ShieldAlert } from "lucide-react-native";
import {
  PERMISSIONS,
  ROLE_LABELS,
  normalizeScheduleShiftCode,
  type EmployeeGroup,
  type RoleCode,
  type ScheduleEntry,
  type ScheduleShiftCode,
  type StoreScheduleResponse,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/src/core/auth/session.store";
import { hasPermission } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { useStoreName } from "@/src/modules/profile/api";
import { readableError } from "@/src/modules/pos/lib/format";
import { employeeGroupApi, scheduleApi, scheduleKeys } from "../api";
import { GroupManagerSheet } from "../components/group-manager-sheet";
import { MonthCalendar, type CalendarMarker } from "../components/month-calendar";
import {
  buildMonthGrid,
  currentMonthKey,
  formatDayTitle,
  monthKeyOf,
  todayString,
} from "../lib/calendar";
import { SHIFT_OPTIONS, SHIFT_STYLES, shiftLabel } from "../lib/shift-style";

/** 排班值：没有休息安排 = 默认全天上班（FULL）；只有休息才落库 */
type ShiftValue = ScheduleShiftCode;

const keyOf = (employeeId: string, date: string): string => `${employeeId}:${date}`;

function splitKey(key: string): { employeeId: string; workDate: string } {
  const index = key.indexOf(":");
  return { employeeId: key.slice(0, index), workDate: key.slice(index + 1) };
}

function rolesText(roles: readonly string[]): string {
  return roles.map((role) => ROLE_LABELS[role as RoleCode] ?? role).join(" / ");
}

/**
 * 排班与休息安排（管理者：店长 / 厨师长；副厨师长经角色继承获得）。
 *
 * 业务模型（2026-12-30 起）：所有在职员工每天默认全天上班（09:30–21:30），
 * 只有休息需要安排（休上午 / 休下午 / 休全天）；点「上班」即恢复默认。
 *
 * 交互模型：选日期 → 当天本店在职员工逐人点休息粒度（默认选中「上班」）→ 改动先暂存（标「待保存」）
 * → 底部「保存（N 项）」一次性批量提交 PUT /schedules（整批事务成功或整批失败）。
 * 暂存制的原因：门店排班常要一次改好几个人/好几天，逐格提交既慢又容易半途失败留下半截排班。
 * 权限只是交互层门控（无 schedule:manage 直接显示无权说明），真正的准入在后端
 * （requirePermission + 门店数据范围 + 只能给本店在职员工排班）。
 */
export function ScheduleManageScreen() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const sessionStatus = useSessionStore((state) => state.status);
  const storeId = user?.storeId ?? null;
  const storeName = useStoreName(storeId);
  const allowed = hasPermission(user, PERMISSIONS.SCHEDULE_MANAGE) && Boolean(storeId);

  const today = useMemo(() => todayString(), []);
  const [month, setMonth] = useState(() => currentMonthKey());
  const [selectedDate, setSelectedDate] = useState(today);
  /** 暂存改动：key=`${employeeId}:${workDate}` → 目标值 */
  const [pending, setPending] = useState<Record<string, ShiftValue>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  /**
   * 快捷名单筛选：按「名单名」而不是 id 记住当前选中（保存名单是整店整体替换，id 每次都会重新生成；
   * 名单名门店内唯一，是稳定的业务 key）。null = 全部（不筛选）。
   */
  const [activeGroupName, setActiveGroupName] = useState<string | null>(null);
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);

  // 查询区间 = 当前月历 42 格首尾（≤ 62 天上限）
  const grid = useMemo(() => buildMonthGrid(month), [month]);
  const from = grid[0]?.date ?? `${month}-01`;
  const to = grid[grid.length - 1]?.date ?? `${month}-28`;

  const storeQuery = useQuery({
    queryKey: scheduleKeys.store(storeId ?? "none", from, to),
    queryFn: () => scheduleApi.store(storeId as string, from, to),
    enabled: sessionStatus === "authenticated" && allowed && Boolean(storeId),
    staleTime: 30_000,
  });
  useRefreshOnFocus(
    storeQuery.refetch,
    sessionStatus === "authenticated" && allowed && Boolean(storeId),
  );

  // 快捷名单：只是显示筛选（读失败不影响排班本身，静默退回「全部」即可）
  const groupsQuery = useQuery({
    queryKey: scheduleKeys.groups(storeId ?? "none"),
    queryFn: () => employeeGroupApi.list(storeId as string),
    enabled: sessionStatus === "authenticated" && allowed && Boolean(storeId),
    staleTime: 60_000,
  });

  const employees = useMemo(() => storeQuery.data?.employees ?? [], [storeQuery.data]);
  const groups = useMemo<EmployeeGroup[]>(() => groupsQuery.data?.groups ?? [], [groupsQuery.data]);
  const activeGroup = useMemo(
    () =>
      activeGroupName === null ? null : (groups.find((g) => g.name === activeGroupName) ?? null),
    [groups, activeGroupName],
  );
  const activeGroupMemberIds = useMemo(
    () => (activeGroup ? new Set(activeGroup.employeeIds) : null),
    [activeGroup],
  );
  // 快捷名单只决定「显示哪些人」：暂存改动（pending）仍按全店员工保存，切名单不会丢改动
  const visibleEmployees = useMemo(
    () =>
      activeGroupMemberIds
        ? employees.filter((employee) => activeGroupMemberIds.has(employee.id))
        : employees,
    [employees, activeGroupMemberIds],
  );

  /** 服务端排班：key → 行 */
  const serverMap = useMemo(() => {
    const map = new Map<string, ScheduleEntry>();
    for (const entry of storeQuery.data?.entries ?? []) {
      map.set(keyOf(entry.employeeId, entry.workDate), entry);
    }
    return map;
  }, [storeQuery.data]);

  /**
   * 服务端排班（只下发休息行）：key → 归一化班次。
   * 没有行、或历史 FULL 行 → 默认全天上班（FULL）。
   */
  const serverValueOf = (key: string): ShiftValue => {
    const entry = serverMap.get(key);
    return entry ? normalizeScheduleShiftCode(entry.shiftCode) : "FULL";
  };

  const valueOf = (key: string): ShiftValue =>
    Object.prototype.hasOwnProperty.call(pending, key)
      ? (pending[key] ?? "FULL")
      : serverValueOf(key);

  /** 与服务端不一致的暂存项（只提交这些） */
  const dirty = useMemo(
    () =>
      Object.entries(pending).filter(([key, value]) => {
        const entry = serverMap.get(key);
        const serverValue = entry ? normalizeScheduleShiftCode(entry.shiftCode) : "FULL";
        return value !== serverValue;
      }),
    [pending, serverMap],
  );

  // 保存成功提示 2.5 秒后自动消失
  useEffect(() => {
    if (!savedNotice) return;
    const timer = setTimeout(() => setSavedNotice(null), 2500);
    return () => clearTimeout(timer);
  }, [savedNotice]);

  const saveMutation = useMutation({
    mutationFn: (items: { key: string; value: ShiftValue }[]) =>
      scheduleApi.batchUpsert({
        storeId: storeId as string,
        // 点「上班」= 恢复默认：提交 null（服务端删除休息行，不落 FULL 行）
        entries: items.map(({ key, value }) => ({
          ...splitKey(key),
          shiftCode: value === "FULL" ? null : value,
        })),
      }),
    onSuccess: (result, items) => {
      setSaveError(null);
      // 先用返回的最新休息行同步本地缓存，再失效重拉：避免保存成功瞬间闪现旧排班
      const affected = new Set(items.map((item) => item.key));
      const queryKey = scheduleKeys.store(storeId as string, from, to);
      queryClient.setQueryData<StoreScheduleResponse>(queryKey, (old) => {
        if (!old) return old;
        const kept = old.entries.filter(
          (entry) => !affected.has(keyOf(entry.employeeId, entry.workDate)),
        );
        return { ...old, entries: [...kept, ...result.entries] };
      });
      setPending({});
      setSavedNotice(`已保存 ${items.length} 项调整`);
      void queryClient.invalidateQueries({ queryKey: scheduleKeys.all });
    },
    onError: (error) => {
      setSavedNotice(null);
      setSaveError(readableError(error, "保存失败，请检查网络后重试"));
    },
  });

  const handleGroupsSaved = (groups: EmployeeGroup[]): void => {
    setGroupManagerOpen(false);
    // 保存接口返回的就是服务端最新名单（整店整体替换后的结果），直接写缓存，不再多打一次读请求
    queryClient.setQueryData(scheduleKeys.groups(storeId as string), {
      storeId: storeId as string,
      groups,
    });
    // 当前选中的名单被改名/删掉 → 回到「全部」，不把用户困在空列表
    if (activeGroupName !== null && !groups.some((group) => group.name === activeGroupName)) {
      setActiveGroupName(null);
    }
  };

  const chooseShift = (employeeId: string, date: string, value: ShiftValue): void => {
    const key = keyOf(employeeId, date);
    setSaveError(null);
    setPending((current) => {
      const next = { ...current };
      if (value === serverValueOf(key)) delete next[key];
      else next[key] = value;
      return next;
    });
  };

  /** 日历标记：只在有休息安排的日期标「休」/「休N」（默认全员上班，不再每天显示「班」） */
  const daySummary = useMemo(() => {
    const map = new Map<string, { full: number; half: number }>();
    const keys = new Set<string>([...serverMap.keys(), ...Object.keys(pending)]);
    for (const key of keys) {
      const { workDate } = splitKey(key);
      const value = Object.prototype.hasOwnProperty.call(pending, key)
        ? (pending[key] ?? "FULL")
        : serverValueOf(key);
      if (value === "FULL") continue;
      const bucket = map.get(workDate) ?? { full: 0, half: 0 };
      if (value === "REST_FULL") bucket.full += 1;
      else bucket.half += 1;
      map.set(workDate, bucket);
    }
    return map;
  }, [serverMap, pending]);

  const markerFor = (date: string): CalendarMarker | null => {
    const bucket = daySummary.get(date);
    if (!bucket) return null;
    const total = bucket.full + bucket.half;
    return {
      text: total > 1 ? `休${total}` : "休",
      className: bucket.full > 0 ? "text-muted-foreground" : "text-warning",
    };
  };

  /** 选中日休息人数（含暂存改动） */
  const restCount = visibleEmployees.filter(
    (employee) => valueOf(keyOf(employee.id, selectedDate)) !== "FULL",
  ).length;

  const errorMessage = storeQuery.isError ? readableError(storeQuery.error, "排班加载失败") : null;

  // ---- 无权 / 非门店账号：如实说明，不渲染空日历 ----
  if (!allowed) {
    return (
      <Screen>
        <ScreenHeader title="排班与休息安排" description="给本店员工排班、排休" />
        <View className="px-4">          <View className="border-border/70 bg-card items-center rounded-3xl border px-5 py-8">
            <View className="bg-muted h-14 w-14 items-center justify-center rounded-2xl">
              <Icon as={ShieldAlert} size={24} className="text-muted-foreground" />
            </View>
            <Text className="text-foreground mt-3 text-[16px] font-bold">
              {storeId ? "没有排班管理权限" : "当前账号未绑定门店"}
            </Text>
            <Text className="text-muted-foreground mt-1.5 text-center text-[13px] leading-5">
              {storeId
                ? "排班与休息安排由店长或厨师长负责。你可以在「我的排班」查看自己的班次。"
                : "总部账号不参与门店排班；请用门店店长或厨师长账号进入。"}
            </Text>
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen edges={["top", "left", "right", "bottom"]}>
      <ScreenHeader
        title="排班与休息安排"
        description={`${storeName} · 默认全员上班，只需安排休息`}
      />

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={appRefreshControl(storeQuery.isRefetching, () => void storeQuery.refetch())}
      >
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
            const nextSelected = monthKeyOf(today) === next ? today : `${next}-01`;
            if (monthKeyOf(selectedDate) !== next) setSelectedDate(nextSelected);
          }}
          markerFor={markerFor}
        />

        {storeQuery.isLoading ? <LoadingState label="正在加载本店排班…" /> : null}

        {errorMessage ? (
          <View className="mt-3">
            <InlineError message={errorMessage} className="mt-0" />
            <Button
              variant="outline"
              size="sm"
              className="mt-3 self-start"
              onPress={() => void storeQuery.refetch()}
            >
              <Icon as={RefreshCw} size={14} className="text-foreground" />
              <Text>重试</Text>
            </Button>
          </View>
        ) : null}

        {!storeQuery.isLoading && !errorMessage ? (
          <>
            <View className="border-info/20 bg-info/5 mt-3 flex-row items-start gap-2 rounded-2xl border px-3 py-2.5">
              <Icon as={Info} size={14} className="text-info mt-0.5 shrink-0" />
              <Text className="text-muted-foreground flex-1 text-[12px] leading-4">
                所有在职员工每天默认全天上班（09:30–21:30），只有休息需要安排；点「上班」恢复默认。
              </Text>
            </View>

            {/* 快捷名单：只筛选显示哪些人（选中名单按名字记，保存后 id 变了也不丢选中） */}
            {employees.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                className="mt-4"
                contentContainerStyle={{ gap: 8, paddingRight: 8 }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: activeGroup === null }}
                  onPress={() => setActiveGroupName(null)}
                  className={cn(
                    "rounded-full border px-3 py-1.5 active:opacity-80",
                    activeGroup === null ? "border-primary bg-primary" : "border-border bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-[12px] font-semibold",
                      activeGroup === null ? "text-primary-foreground" : "text-muted-foreground",
                    )}
                  >
                    全部 {employees.length}
                  </Text>
                </Pressable>
                {groups.map((group) => {
                  const active = activeGroup?.name === group.name;
                  return (
                    <Pressable
                      key={group.name}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setActiveGroupName(group.name)}
                      className={cn(
                        "rounded-full border px-3 py-1.5 active:opacity-80",
                        active ? "border-primary bg-primary" : "border-border bg-card",
                      )}
                    >
                      <Text
                        className={cn(
                          "text-[12px] font-semibold",
                          active ? "text-primary-foreground" : "text-muted-foreground",
                        )}
                      >
                        {group.name} {group.employeeIds.length}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="管理快捷名单"
                  onPress={() => setGroupManagerOpen(true)}
                  className="border-border bg-card flex-row items-center gap-1 rounded-full border px-3 py-1.5 active:opacity-80"
                >
                  <Icon as={Settings2} size={13} className="text-foreground" />
                  <Text className="text-foreground text-[12px] font-semibold">管理名单</Text>
                </Pressable>
              </ScrollView>
            ) : null}

            <View className="mt-4 mb-2 flex-row items-center justify-between gap-2 px-1">
              <View className="flex-1">
                <Text className="text-foreground text-[15px] font-bold">
                  {formatDayTitle(selectedDate)}
                  {selectedDate === today ? " · 今天" : ""}
                </Text>
                <Text className="text-muted-foreground mt-0.5 text-[11px]">
                  {restCount === 0
                    ? "默认全员全天上班 · 暂无休息安排"
                    : `默认全员全天上班 · 当天休息 ${restCount} 人`}
                </Text>
              </View>
              <Text className="text-muted-foreground text-[12px]">
                {activeGroup
                  ? `显示 ${visibleEmployees.length}/${employees.length} 人`
                  : `在职 ${employees.length} 人`}
              </Text>
            </View>

            {employees.length === 0 ? (
              <View className="border-border/70 bg-card rounded-3xl border px-4 py-6">
                <Text className="text-muted-foreground text-center text-[13px] leading-5">
                  本店暂无在职员工，无法排班。请先在管理端维护员工归属。
                </Text>
              </View>
            ) : visibleEmployees.length === 0 ? (
              <View className="border-border/70 bg-card rounded-3xl border px-4 py-6">
                <Text className="text-muted-foreground text-center text-[13px] leading-5">
                  「{activeGroup?.name}
                  」里还没有在职员工。点上方「管理名单」调整，或切回「全部」排班。
                </Text>
              </View>
            ) : (
              <View className="border-border/70 bg-card overflow-hidden rounded-3xl border">
                {visibleEmployees.map((employee, index) => {
                  const key = keyOf(employee.id, selectedDate);
                  const value = valueOf(key);
                  const isDirty = dirty.some(([dirtyKey]) => dirtyKey === key);
                  return (
                    <View
                      key={employee.id}
                      className={`px-4 py-3 ${index > 0 ? "border-border/60 border-t" : ""}`}
                    >
                      <View className="flex-row items-center gap-2.5">
                        <View className="bg-muted h-9 w-9 items-center justify-center rounded-full">
                          <Text className="text-foreground text-[14px] font-bold">
                            {employee.name.slice(0, 1)}
                          </Text>
                        </View>
                        <View className="flex-1">
                          <Text
                            className="text-foreground text-[15px] font-semibold"
                            numberOfLines={1}
                          >
                            {employee.name}
                          </Text>
                          <Text
                            className="text-muted-foreground mt-0.5 text-[11px]"
                            numberOfLines={1}
                          >
                            {rolesText(employee.roles)} · 工号 {employee.employeeNo}
                          </Text>
                        </View>
                        {isDirty ? (
                          <View className="bg-warning/10 rounded-full px-2 py-0.5">
                            <Text className="text-warning text-[10px] font-semibold">待保存</Text>
                          </View>
                        ) : null}
                      </View>

                      {/* 班次段选：上班（默认）/ 休上午 / 休下午 / 休全天 */}
                      <View className="bg-muted mt-2.5 flex-row rounded-xl p-0.5">
                        {SHIFT_OPTIONS.map((code) => {
                          const active = value === code;
                          const style = SHIFT_STYLES[code];
                          return (
                            <Pressable
                              key={code}
                              accessibilityRole="button"
                              accessibilityLabel={`${employee.name} ${shiftLabel(code)}`}
                              accessibilityState={{ selected: active }}
                              onPress={() => chooseShift(employee.id, selectedDate, code)}
                              className={`flex-1 items-center rounded-[10px] py-1.5 active:opacity-80 ${
                                active ? (code === "REST_FULL" ? "bg-card" : style.tint) : ""
                              }`}
                            >
                              <Text
                                className={`text-[12px] font-semibold ${
                                  active
                                    ? code === "REST_FULL"
                                      ? "text-foreground"
                                      : style.marker
                                    : "text-muted-foreground"
                                }`}
                              >
                                {shiftLabel(code)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  );
                })}
              </View>
            )}

            <Text className="text-muted-foreground mt-3 px-1 text-[11px] leading-4">
              默认全员全天上班（09:30–21:30）。休息按半天或全天安排：休上午只上下午段，休下午只上上午段，休全天无需打卡；点「上班」恢复默认。
            </Text>
          </>
        ) : null}
      </ScrollView>

      {/* 底部保存栏：只在有暂存改动时出现，避免常驻占空间 */}
      {dirty.length > 0 || saveError || savedNotice ? (
        <View className="border-border bg-card border-t px-4 pt-3 pb-3">
          {saveError ? <InlineError message={saveError} className="mt-0 mb-3" /> : null}
          {savedNotice ? (
            <View className="mb-3 flex-row items-center justify-center gap-1.5">
              <Icon as={Check} size={14} className="text-primary" />
              <Text className="text-primary text-[12px] font-semibold">{savedNotice}</Text>
            </View>
          ) : null}
          {dirty.length > 0 ? (
            <View className="flex-row items-center gap-3">
              <Button
                variant="outline"
                size="lg"
                disabled={saveMutation.isPending}
                onPress={() => {
                  setSaveError(null);
                  setPending({});
                }}
              >
                <Text>放弃</Text>
              </Button>
              <Button
                size="lg"
                className="flex-1"
                disabled={saveMutation.isPending}
                onPress={() => {
                  setSaveError(null);
                  saveMutation.mutate(dirty.map(([key, value]) => ({ key, value })));
                }}
              >
                <Text>{saveMutation.isPending ? "保存中…" : `保存（${dirty.length} 项）`}</Text>
              </Button>
            </View>
          ) : null}
        </View>
      ) : null}

      {groupManagerOpen ? (
        <GroupManagerSheet
          storeId={storeId as string}
          groups={groups}
          employees={employees}
          onClose={() => setGroupManagerOpen(false)}
          onSaved={handleGroupsSaved}
        />
      ) : null}
    </Screen>
  );
}
