import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Armchair, Check, Users, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SHEET_MAX_WIDTH, sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import {
  SOCKET_EVENTS,
  type DiningTable,
  type TableSession,
  type TableSessionEntryTicket,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { useRealtimeStatus } from "@/src/core/realtime/use-realtime-status";
import { useStaffSocketEvents } from "@/src/core/realtime/use-staff-socket-events";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { cn } from "@/lib/utils";
import { posApi, posKeys } from "@/src/modules/pos/api";
import { TableOpenFields } from "@/src/modules/pos/components/table-open-fields";
import { readableError } from "@/src/modules/pos/lib/format";

const DINE_IN_LIVE_EVENTS = [
  SOCKET_EVENTS.STORE_SESSION_UPDATED,
  SOCKET_EVENTS.CONSUMER_ORDER_CREATED,
] as const;

export interface DineInSheetProps {
  storeId: string;
  /** 从门店空闲桌详情「去点单」进入时预选该桌，省掉再找一次桌 */
  initialTableId?: string | null;
  onClose: () => void;
  /**
   * 换票成功：交给父级拼 WebView 地址（父级做同源校验后打开）。
   * addOn=true 表示选的是「用餐中」的桌：进去是在同一会话续点（加菜），不是首次点单。
   */
  onTicket: (ticket: TableSessionEntryTicket, addOn: boolean) => void;
}

/** 桌位三种情形：可直接点单（用餐中）、空闲可开台、待清台（结账后加菜要先重新开台） */
type TableState = "OPEN" | "IDLE" | "TO_CLEAR";

interface StateVisual {
  label: string;
  hint: string;
  badge: string;
  badgeText: string;
  dot: string;
}

/**
 * 状态配色刻意用「蓝 / 灰 / 橙」区分，不再整页铺品牌绿：
 * 只有「已选中」用深色描边 + 绿色对勾做轻强调，主按钮保留品牌绿作为唯一重色块。
 */
const STATE_VISUAL: Record<TableState, StateVisual> = {
  OPEN: {
    label: "用餐中",
    hint: "可加菜",
    badge: "bg-info/10",
    badgeText: "text-info",
    dot: "#2563EB",
  },
  IDLE: {
    label: "空闲",
    hint: "可开台",
    badge: "bg-muted",
    badgeText: "text-muted-foreground",
    dot: "#9AA3AF",
  },
  TO_CLEAR: {
    label: "待清台",
    hint: "重开加菜",
    badge: "bg-warning/10",
    badgeText: "text-warning",
    dot: "#C76005",
  },
};

const LEGEND_ORDER: readonly TableState[] = ["OPEN", "IDLE", "TO_CLEAR"];

interface TableRow {
  table: DiningTable;
  session?: TableSession;
  state: TableState;
}

/**
 * 堂食代客点单：选桌 → 换票 → 进顾客同一套点单界面。
 *
 * 业务前提（用户 2026-12-21 明确）：顾客能自己扫就自己扫（小程序/web 自助点单）；
 * App 点单只在「顾客不想自己点、让服务员代点」时使用，所以这里必须由服务员**指定桌台**，
 * 而不是像顾客那样靠桌码定位。
 *
 * 三种桌态的处理（与设计文档 §3.4 一致）：
 * - 用餐中（OPEN 会话）：直接换票进入本桌，代客点单就是加菜（同一会话新一轮订单，出「加菜」标记）；
 * - 空闲：先开台（默认 2 人，可改，可填开台备注）再换票——App 里唯一可开台的位置；
 * - 待清台（SETTLED，顾客结完账还没走又要加菜）：**先确认**，再重新开台（`POST /table-sessions/:id/reopen`，
 *   SETTLED → OPEN，同会话续点）并换票，加完菜按正常流程重新收款 + 结账。已清台（CLOSED）桌不出现。
 * 权限：开台、重新开台、换票（entry-ticket）都要求前厅 `pos:floor:write`——无权限账号看不到开台表单、
 * 主按钮不可用，只提示「请让有前厅权限的同事开台」（设计 §3.4-2 / 验收清单）。
 * 停用桌不展示：停用桌本就不该有生意。
 *
 * 布局（2026-12-22 重新设计）：
 * - 顶部用三色状态汇总条代替整页绿色；
 * - 桌台按区域分区、手机 2 列 / 宽屏 3 列宫格，状态用「蓝=用餐中 / 灰=空闲 / 橙=待清台」区分；
 * - 选中态只保留深色描边 + 绿色对勾，避免所有桌卡都发绿；底部单独放开台设置与唯一主按钮。
 */
export function DineInSheet({ storeId, initialTableId, onClose, onTicket }: DineInSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide, width: windowWidth, height: windowHeight } = useResponsive();
  const user = useSessionStore((state) => state.user);
  /** 前厅写权限：开台 / 重新开台 / 换票都要它；没有就只给提示，不摆开台表单 */
  const canFloor = canUsePos(user, "floor");
  const [selectedId, setSelectedId] = useState<string | null>(initialTableId ?? null);
  const [partySize, setPartySize] = useState(2);
  const [remark, setRemark] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** 待清台桌点主按钮：先出确认条（重新开台会把已结账会话重新激活，有账务影响，与门店现场口径一致） */
  const [confirmReopen, setConfirmReopen] = useState(false);
  /** 同步在途标记：防连点（连点两次会重复 createSession → 第二次 409） */
  const pendingRef = useRef(false);

  // 宫格宽度按弹层实际宽度计算：竖屏 2 列，宽屏 3 列；宽度 480 以上才放 3 列，避免小屏字挤
  const sheetWidth = Math.min(windowWidth, isWide ? SHEET_MAX_WIDTH : windowWidth);
  const gridColumns = sheetWidth >= 480 ? 3 : 2;
  const tileWidth = Math.max(
    0,
    Math.floor((sheetWidth - 40 - 8 * (gridColumns - 1)) / gridColumns),
  );

  // 桌态以实时为主、轮询兜底：在线时 30 秒兜底，断线回到 10 秒；
  // 弹层卸载即停，App 退后台时 react-query 自动暂停，不摆「刷新」按钮。
  const queryClient = useQueryClient();
  const realtimeStatus = useRealtimeStatus();
  const AUTO_REFRESH_MS = 10_000;
  const liveRefreshMs = realtimeStatus === "connected" ? 30_000 : AUTO_REFRESH_MS;
  const tablesQuery = useQuery({
    queryKey: posKeys.tables(storeId),
    queryFn: () => posApi.tables(storeId),
    staleTime: 30_000,
    refetchInterval: liveRefreshMs,
  });

  const sessionsQuery = useQuery({
    queryKey: posKeys.sessions(storeId),
    queryFn: () => posApi.sessions({ storeId }),
    staleTime: 10_000,
    refetchInterval: liveRefreshMs,
  });

  // 选桌期间别桌被开台/结账/加菜：本店会话或点单事件到达后合并成一次静默刷新
  const liveSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleLiveSync = useCallback(() => {
    if (liveSyncTimer.current) return;
    liveSyncTimer.current = setTimeout(() => {
      liveSyncTimer.current = null;
      void queryClient.invalidateQueries({ queryKey: posKeys.tables(storeId) });
      void queryClient.invalidateQueries({ queryKey: posKeys.sessions(storeId) });
    }, 400);
  }, [queryClient, storeId]);

  useEffect(
    () => () => {
      if (liveSyncTimer.current) clearTimeout(liveSyncTimer.current);
      liveSyncTimer.current = null;
    },
    [],
  );

  useStaffSocketEvents(DINE_IN_LIVE_EVENTS, scheduleLiveSync, Boolean(storeId));

  const rows = useMemo<TableRow[]>(() => {
    const tables = (tablesQuery.data ?? []).filter(
      (table: DiningTable) => table.status === "ENABLED",
    );
    const byTable = new Map<string, TableSession>();
    for (const session of sessionsQuery.data ?? []) {
      if (session.status === "OPEN" || session.status === "SETTLED") {
        byTable.set(session.tableId, session);
      }
    }
    return tables.map((table) => {
      const session = byTable.get(table.id);
      const state: TableState = !session
        ? "IDLE"
        : session.status === "SETTLED"
          ? "TO_CLEAR"
          : "OPEN";
      return { table, session, state };
    });
  }, [tablesQuery.data, sessionsQuery.data]);

  const counts = useMemo(() => {
    const result: Record<TableState, number> = { OPEN: 0, IDLE: 0, TO_CLEAR: 0 };
    for (const row of rows) result[row.state] += 1;
    return result;
  }, [rows]);

  const zoneGroups = useMemo(() => {
    const grouped = new Map<string, TableRow[]>();
    for (const row of rows) {
      const zone = row.table.zone?.trim() || "未分区";
      const list = grouped.get(zone);
      if (list) list.push(row);
      else grouped.set(zone, [row]);
    }
    return [...grouped.entries()].map(([zone, items]) => ({ zone, items }));
  }, [rows]);

  const selected = rows.find((row) => row.table.id === selectedId) ?? null;

  /** 一条主按钮三种语义：用餐中直接换票 / 空闲先开台再换票 / 待清台先重新开台再换票 */
  const startMutation = useMutation({
    mutationFn: async (row: TableRow) => {
      if (row.state === "TO_CLEAR" && row.session) {
        // 结账后加菜：SETTLED → OPEN（同会话续点，加完重新收款 + 结账）
        await posApi.reopenSession(row.session.id);
        return posApi.entryTicket(row.session.id);
      }
      let sessionId = row.session?.id;
      if (row.state === "IDLE" || !sessionId) {
        const created = await posApi.createSession({
          tableId: row.table.id,
          partySize,
          remark: remark.trim() || undefined,
        });
        sessionId = created.id;
      }
      return posApi.entryTicket(sessionId);
    },
    onSuccess: (ticket, row) => {
      setError(null);
      // 只有空闲桌是新开台首次点单；用餐中 / 重新开台都是同一会话续点（加菜）
      onTicket(ticket, row.state !== "IDLE");
    },
    onError: (err) => {
      setError(readableError(err, "换票失败，请重试"));
      // 开台 / 重新开台可能已经成功、只是换票失败：立刻刷新桌态。
      // 否则本地还是旧的「空闲 / 待清台」，再点一次会重复开台（409 同桌已有占用会话）卡死。
      void Promise.all([tablesQuery.refetch(), sessionsQuery.refetch()]);
    },
  });

  const loading = tablesQuery.isLoading || sessionsQuery.isLoading;
  // 静默轮询出错时不把已经拿到的桌台列表换成错误页；只有「一份数据都没有 + 报错」才算加载失败
  const loadError =
    (tablesQuery.data === undefined ? tablesQuery.error : null) ??
    (sessionsQuery.data === undefined ? sessionsQuery.error : null);
  const pending = startMutation.isPending;
  const retry = () => {
    setError(null);
    void Promise.all([tablesQuery.refetch(), sessionsQuery.refetch()]);
  };

  const submit = () => {
    if (!selected || pendingRef.current || !canFloor) return;
    if (selected.state === "TO_CLEAR" && !confirmReopen) {
      setError(null);
      setConfirmReopen(true);
      return;
    }
    setError(null);
    setConfirmReopen(false);
    pendingRef.current = true;
    startMutation.mutate(selected, {
      onSettled: () => {
        pendingRef.current = false;
      },
    });
  };

  const listMaxHeight = Math.max(170, Math.min(330, windowHeight * 0.36));

  return (
    <View className="absolute inset-0 z-20 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭选桌"
        onPress={pending ? undefined : onClose}
      />

      <View
        className="bg-card rounded-t-3xl px-5 pt-3"
        style={[
          // 底部动作行离屏幕底边留够呼吸位：安全区（≥16）+ 12；
          // Tab 页里进入选桌时底栏会被隐藏（见 tab-bar-visibility.ts），这里按自身安全区贴底即可
          { paddingBottom: Math.max(insets.bottom, 16) + 12, maxHeight: "86%" },
          sheetFrameStyle(isWide, insets.bottom),
        ]}
      >
        <View className="mb-3 items-center">
          <View className="bg-border h-1 w-10 rounded-full" />
        </View>

        <View className="flex-row items-start justify-between">
          <View className="flex-1 pr-3">
            <View className="flex-row items-center gap-2">
              <Text className="text-foreground text-[18px] font-bold">堂食点单 · 选桌</Text>
              {!loading && !loadError && rows.length > 0 ? (
                <View className="bg-muted rounded-full px-2 py-0.5">
                  <Text className="text-muted-foreground text-[10px] font-medium">
                    共 {rows.length} 桌
                  </Text>
                </View>
              ) : null}
            </View>
            <Text className="text-muted-foreground mt-1 text-[12px] leading-4">
              选择桌台进入点单；用餐中为加菜，空闲桌开台后点单。
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭选桌"
            disabled={pending}
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        {rows.length > 0 && !loading && !loadError ? (
          <View className="mt-3 flex-row gap-2">
            {LEGEND_ORDER.map((state) => {
              const visual = STATE_VISUAL[state];
              return (
                <View
                  key={state}
                  className="bg-muted/60 flex-1 flex-row items-center justify-center gap-1.5 rounded-xl px-2 py-2"
                >
                  <View
                    style={{ backgroundColor: visual.dot }}
                    className="h-1.5 w-1.5 rounded-full"
                  />
                  <Text className="text-muted-foreground text-[11px] font-medium">
                    {visual.label} {counts[state]}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {loading ? (
          <View className="py-10">
            <LoadingState label="正在读取本店桌台…" />
          </View>
        ) : loadError ? (
          <View className="gap-3 py-6">
            <InlineError message={readableError(loadError, "桌台加载失败")} />
            <Button variant="outline" onPress={retry}>
              <Text>重试</Text>
            </Button>
          </View>
        ) : rows.length === 0 ? (
          <View className="items-center gap-2 py-8">
            <View className="bg-muted h-11 w-11 items-center justify-center rounded-2xl">
              <Icon as={Armchair} size={20} className="text-muted-foreground" />
            </View>
            <Text className="text-foreground text-[14px] font-semibold">本店还没有启用的桌台</Text>
            <Text className="text-muted-foreground text-center text-[12px] leading-4">
              请先在管理端维护桌台档案。
            </Text>
          </View>
        ) : (
          <ScrollView
            className="mt-3"
            style={{ maxHeight: listMaxHeight, flexShrink: 1 }}
            contentContainerStyle={{ paddingBottom: 2 }}
            showsVerticalScrollIndicator={false}
          >
            {zoneGroups.map(({ zone, items }) => (
              <View key={zone} className="mb-4">
                <View className="mb-1.5 flex-row items-center justify-between px-0.5">
                  <View className="flex-row items-center gap-1.5">
                    <View className="bg-foreground/20 h-3 w-[3px] rounded-full" />
                    <Text className="text-foreground text-[12px] font-semibold">{zone}</Text>
                  </View>
                  <Text className="text-muted-foreground text-[10px]">{items.length} 张桌</Text>
                </View>

                <View className="flex-row flex-wrap gap-2">
                  {items.map((row) => {
                    const visual = STATE_VISUAL[row.state];
                    const active = row.table.id === selectedId;
                    const peopleText = row.session
                      ? `${row.session.partySize} 人 · ${row.table.capacity} 座`
                      : `${row.table.capacity} 座`;
                    return (
                      <Pressable
                        key={row.table.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${row.table.name}，${visual.label}，${visual.hint}`}
                        accessibilityState={{ selected: active }}
                        disabled={pending}
                        onPress={() => {
                          setSelectedId(row.table.id);
                          setError(null);
                          setConfirmReopen(false);
                        }}
                        style={{ width: tileWidth, borderWidth: active ? 1.5 : 1 }}
                        className={cn(
                          "bg-card active:opacity-85 rounded-2xl border p-3",
                          active ? "border-foreground" : "border-border/70",
                        )}
                      >
                        <View className="flex-row items-start justify-between gap-1.5">
                          <View className="min-w-0 flex-1">
                            <Text
                              className="text-foreground text-[18px] font-bold leading-6"
                              numberOfLines={1}
                            >
                              {row.table.name}
                            </Text>
                            <Text
                              className="text-muted-foreground mt-0.5 text-[11px]"
                              numberOfLines={1}
                            >
                              {row.table.zone?.trim() || "未分区"}
                            </Text>
                          </View>
                          {active ? (
                            <View className="bg-primary h-5 w-5 items-center justify-center rounded-full">
                              <Icon
                                as={Check}
                                size={12}
                                strokeWidth={3}
                                className="text-primary-foreground"
                              />
                            </View>
                          ) : (
                            <View
                              style={{ backgroundColor: visual.dot }}
                              className="mt-2 h-2 w-2 rounded-full"
                            />
                          )}
                        </View>

                        <View className="mt-2 flex-row items-center gap-1">
                          <Icon as={Users} size={12} className="text-muted-foreground" />
                          <Text
                            className="text-muted-foreground text-[11px]"
                            numberOfLines={1}
                          >
                            {peopleText}
                          </Text>
                        </View>

                        <View className="mt-2.5 flex-row items-center justify-between gap-1">
                          <View className={cn("rounded-md px-1.5 py-0.5", visual.badge)}>
                            <Text className={cn("text-[10px] font-semibold", visual.badgeText)}>
                              {visual.label}
                            </Text>
                          </View>
                          <Text
                            className="text-muted-foreground text-[10px]"
                            numberOfLines={1}
                          >
                            {visual.hint}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))}
          </ScrollView>
        )}

        {/* 空闲桌要同时开台：开台表单（人数 + 备注），这是 App 内唯一可开台的位置 */}
        {selected?.state === "IDLE" && canFloor ? (
          <View className="border-border/70 bg-background mt-3 rounded-2xl border px-4 py-3">
            <View className="mb-2 flex-row items-center justify-between">
              <Text className="text-foreground text-[13px] font-semibold">
                开台信息 · {selected.table.name}
              </Text>
              <Text className="text-muted-foreground text-[11px]">
                {selected.table.zone?.trim() || "未分区"}
              </Text>
            </View>
            <TableOpenFields
              partySize={partySize}
              onPartySizeChange={(size) => {
                setPartySize(size);
                setError(null);
              }}
              remark={remark}
              onRemarkChange={(text) => {
                setRemark(text);
                setError(null);
              }}
              capacity={selected.table.capacity}
              disabled={pending}
            />
          </View>
        ) : null}

        {/* 待清台桌重新开台前的确认（有账务影响，先确认再继续） */}
        {selected?.state === "TO_CLEAR" && confirmReopen && canFloor ? (
          <View className="bg-muted mt-3 rounded-2xl p-3">
            <Text className="text-foreground text-[13px] leading-5">
              「{selected.table.name}」已结账待清台。重新开台后可继续加菜，加完需重新收款并结账。
            </Text>
            <View className="mt-3 flex-row gap-2">
              <Button
                variant="outline"
                className="flex-1"
                disabled={pending}
                onPress={() => setConfirmReopen(false)}
              >
                <Text>取消</Text>
              </Button>
              <Button className="flex-1" disabled={pending} onPress={submit}>
                <Text>{pending ? "正在进入…" : "确认重新开台"}</Text>
              </Button>
            </View>
          </View>
        ) : null}

        {error ? <InlineError message={error} /> : null}

        {/* 底部只留一个主按钮：桌态已在后台静默刷新（见上面的 refetchInterval），不再摆「刷新」按钮。
            待清台桌先出确认条、由确认条里的「确认重新开台」走 submit；无前厅权限时不摆按钮只给提示 */}
        {!canFloor ? (
          <Text className="text-muted-foreground mt-4 text-center text-[12px] leading-5">
            当前账号没有前厅点单权限，请让有前厅权限的同事开台 / 代客点单。
          </Text>
        ) : selected?.state === "TO_CLEAR" && confirmReopen ? null : (
          <View className="mt-4 flex-row items-center gap-3">
            <Button size="lg" className="flex-1" onPress={submit} disabled={!selected || pending}>
              <Text>
                {pending
                  ? "正在进入…"
                  : !selected
                    ? "请先选择桌台"
                    : selected.state === "IDLE"
                      ? `开台 ${selected.table.name} · ${partySize} 人并点单`
                      : selected.state === "OPEN"
                        ? `进入 ${selected.table.name} 加菜`
                        : `重新开台 ${selected.table.name} 并加菜`}
              </Text>
            </Button>
          </View>
        )}
      </View>
    </View>
  );
}