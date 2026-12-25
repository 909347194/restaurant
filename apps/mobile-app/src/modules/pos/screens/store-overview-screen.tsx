import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ORDER_STATUS_LABELS,
  SOCKET_EVENTS,
  type Order,
  type TableSession,
} from "@restaurant/shared";
import { Armchair, ChevronLeft, Package, Users } from "lucide-react-native";
import { router } from "expo-router";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { useStaffSocketEvents } from "@/src/core/realtime/use-staff-socket-events";
import { useRealtimeStatus } from "@/src/core/realtime/use-realtime-status";
import { gridTileWidth } from "@/src/core/ui/responsive";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos, isHeadquarters } from "@/src/core/permissions/access";
import { useStoreName } from "@/src/modules/profile/api";
import { posApi, posKeys } from "../api";
import { TableDetailSheet, type SelectedTable } from "../components/table-detail-sheet";
import { TakeoutDetailSheet } from "../components/takeout-detail-sheet";
import { formatClock, formatDuration, shortOrderNo } from "../lib/format";
import { formatMoney } from "@/src/shared/format/money";
import {
  deriveTableDisplayState,
  TABLE_DISPLAY_STATE_LABELS,
  tableServingSummaryText,
  type TableDisplayState,
} from "../lib/table-serving";

/** 现场大盘关心的门店事件：桌会话状态变更 + 顾客自助新下单（都会改变桌态或该桌已点菜单） */
const STORE_LIVE_EVENTS = [
  SOCKET_EVENTS.STORE_SESSION_UPDATED,
  SOCKET_EVENTS.STORE_TAKEOUT_UPDATED,
  SOCKET_EVENTS.CONSUMER_ORDER_CREATED,
] as const;

/** 现场外带区只展示「还在流转」的单：已收款待制作/制作中/待收款；完成与取消自动移出 */
const TAKEOUT_ACTIVE_STATUSES: ReadonlySet<Order["status"]> = new Set([
  "CREATED",
  "PAID",
  "PREPARING",
]);

const TABLE_CARD: Record<TableDisplayState, string> = {
  IDLE: "border-border/70 bg-card",
  OPENED: "border-primary/25 bg-primary/5",
  HELD: "border-sky-500/40 bg-sky-500/5",
  SERVING: "border-primary/40 bg-primary/5",
  SERVED: "border-info/35 bg-info/5",
  TO_CLEAR: "border-warning/40 bg-warning/10",
};

const TABLE_DOT: Record<TableDisplayState, string> = {
  IDLE: "#B8BFC9",
  OPENED: "#089151",
  HELD: "#0EA5E9",
  SERVING: "#089151",
  SERVED: "#2F7FA3",
  TO_CLEAR: "#C76005",
};

/** 桌卡右上角主状态：出餐中/等叫都带待上道数，一眼知道还差几道 */
function tableStateChipText(
  state: TableDisplayState,
  session: Pick<TableSession, "serving"> | undefined | null,
): string {
  if (state === "SERVING" && session) return `出餐中 · 待上 ${session.serving.pending}`;
  if (state === "HELD" && session) return `等叫 · 待上 ${session.serving.pending}`;
  return TABLE_DISPLAY_STATE_LABELS[state];
}

/**
 * 门店（底部第 2 格）：本店现场概览（只读查看）。
 *
 * 给谁用：店长/经理巡场、服务员查看桌况、老板在外面看一眼店里现在怎么样。
 * 大盘回答三个问题：**还有几张空桌 / 几桌在吃 / 几桌待清**。
 * 数据来自桌台档案 + 桌会话两个接口。**本页只展示桌态与客流，不展示营业金额**；
 * 账单金额只在点开桌卡后的桌台详情浮层里出现。
 *
 * 点桌卡打开「桌台详情浮层」（TableDetailSheet）：只看桌况、账单汇总与当前已点菜单，
 * **不提供开台、收款、结账、清台、重新开台等写操作**（用户 2026-12-22 明确：未开台桌不应在这里开台，
 * 这里就是查看经营信息和该桌当前下单的菜单）。开台点单 / 加菜走底部「点单」Tab 的员工入口，
 * 正式收银、打印与清台仍在门店桌面端完成。权限仍按前厅（pos:floor:write）或总部门控进入查看。
 */
export function StoreOverviewScreen({
  embedded = false,
  storeId: storeIdProp,
  hideHeader = false,
  edges = ["top", "left", "right"],
}: {
  embedded?: boolean;
  /** 指定门店（总部从门店列表进入 `/pos/tables?storeId=…`）；不传取当前账号所属门店 */
  storeId?: string | null;
  /** 嵌入门店页「现场」列时由 StoreHubScreen 统一渲染页头，本组件不再重复页头 */
  hideHeader?: boolean;
  /** 嵌入父级 Screen 时传空数组，避免双重安全区 */
  edges?: ("top" | "bottom" | "left" | "right")[];
} = {}) {
  const user = useSessionStore((state) => state.user);
  // 桌台宫格随视口列数变化（竖屏 2 列 → 横屏 / 宽屏 3~4 列）
  const { width: windowWidth } = useWindowDimensions();
  const { width: tableTileWidth } = gridTileWidth(windowWidth);
  const storeId = storeIdProp ?? user?.storeId ?? null;
  const storeName = useStoreName(storeId);
  const hq = isHeadquarters(user);
  // 门店视角：有前厅权限可看本店现场；总部职能域：跨店只读巡检（只读接口 + 数据范围）
  // 本页只读，不再因是否有写权限区分开台/收款按钮。
  const allowed = Boolean(storeId) && (canUsePos(user, "floor") || hq);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [selectedTakeoutId, setSelectedTakeoutId] = useState<string | null>(null);

  /**
   * 实时优先、轮询兜底：实时通道在线时桌态由推送驱动，轮询退成 60s 兜底；
   * 断线/重连中恢复 15s，通道故障时数据不会变得更旧。
   */
  const realtimeStatus = useRealtimeStatus();

  const tablesQuery = useQuery({
    queryKey: posKeys.tables(storeId ?? "none"),
    queryFn: () => posApi.tables(storeId as string),
    enabled: allowed,
    staleTime: 30_000,
  });

  const sessionsQuery = useQuery({
    queryKey: posKeys.sessions(storeId ?? "none"),
    queryFn: () => posApi.sessions({ storeId: storeId as string }),
    enabled: allowed,
    staleTime: 10_000,
    // 桌态是现场共享数据：实时通道在线时 60s 兜底轮询，断线时回到 15s（不闪 loading）
    refetchInterval: realtimeStatus === "connected" ? 60_000 : 15_000,
  });

  // 外带单（不占桌台，之前现场看不到）：按 dineType 过滤取近期外带单，再筛出仍在流转的
  const takeoutQuery = useQuery({
    queryKey: posKeys.takeoutOrders(storeId ?? "none"),
    queryFn: () => posApi.orders({ storeId: storeId as string, dineType: "TAKEOUT", pageSize: 100 }),
    enabled: allowed,
    staleTime: 10_000,
    refetchInterval: realtimeStatus === "connected" ? 60_000 : 15_000,
  });

  /**
   * 回到本页（切回门店 Tab / 从点单或桌台浮层返回）立即静默同步一次：
   * 在点单页刚开台、刚下过单，回来不该再等下一个轮询周期。首次挂载交给 useQuery 自己拉，不重复请求。
   */
  const refetchTables = tablesQuery.refetch;
  const refetchSessions = sessionsQuery.refetch;
  const refetchTakeout = takeoutQuery.refetch;
  const syncTableState = useCallback(() => {
    void refetchTables();
    void refetchSessions();
    void refetchTakeout();
  }, [refetchSessions, refetchTables, refetchTakeout]);
  // 回到门店页（切回 Tab / 从点单或桌台浮层返回）立即静默同步；首次挂载交给查询自己拉
  useRefreshOnFocus(syncTableState, allowed);

  const liveSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryClient = useQueryClient();
  /** 服务端在本店 Room 广播「会话变更 / 顾客自助下单」→ 合并成一次静默刷新（一桌连下几单只拉一次） */
  const scheduleLiveSync = useCallback(() => {
    if (liveSyncTimer.current) return;
    liveSyncTimer.current = setTimeout(() => {
      liveSyncTimer.current = null;
      void syncTableState();
      // 正开着的桌台详情浮层（账单汇总 + 已点菜单）一并失效，避免浮层停在旧菜单上
      void queryClient.invalidateQueries({ queryKey: posKeys.sessionDetail(selectedTableId ?? "none") });
      if (selectedTakeoutId) {
        void queryClient.invalidateQueries({ queryKey: posKeys.orderDetail(selectedTakeoutId) });
      }
    }, 400);
  }, [queryClient, selectedTableId, selectedTakeoutId, syncTableState]);

  useEffect(
    () => () => {
      if (liveSyncTimer.current) clearTimeout(liveSyncTimer.current);
      liveSyncTimer.current = null;
    },
    [],
  );

  useStaffSocketEvents(
    STORE_LIVE_EVENTS,
    scheduleLiveSync,
    allowed,
  );

  // 断线期间可能漏掉事件：重连成功立即补偿一次同步（首次建连由查询自己拉，不重复请求）
  const scheduleLiveSyncRef = useRef(scheduleLiveSync);
  useEffect(() => {
    scheduleLiveSyncRef.current = scheduleLiveSync;
  }, [scheduleLiveSync]);
  const prevRealtimeStatusRef = useRef(realtimeStatus);
  const everConnectedRef = useRef(realtimeStatus === "connected");
  useEffect(() => {
    const prev = prevRealtimeStatusRef.current;
    prevRealtimeStatusRef.current = realtimeStatus;
    if (realtimeStatus !== "connected") return;
    if (everConnectedRef.current && prev !== "connected") {
      scheduleLiveSyncRef.current();
    }
    everConnectedRef.current = true;
  }, [realtimeStatus]);

  // 开台时长要自己走：接口不会每秒推，页面停留时按 30s 重算，避免显示"坐了 0 分钟"直到手动刷新
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const metrics = useMemo(() => {
    const tables = (tablesQuery.data ?? []).filter((table) => table.status === "ENABLED");
    const sessions = sessionsQuery.data ?? [];
    const live = sessions.filter((s) => s.status === "OPEN" || s.status === "SETTLED");
    const byTable = new Map<string, (typeof live)[number]>();
    for (const session of live) byTable.set(session.tableId, session);

    const sum = (pick: (s: (typeof live)[number]) => number) =>
      live.reduce((acc, session) => acc + pick(session), 0);

    return {
      tables,
      live,
      byTable,
      occupied: tables.filter((t) => byTable.has(t.id) && byTable.get(t.id)?.status === "OPEN")
        .length,
      toClear: tables.filter((t) => byTable.get(t.id)?.status === "SETTLED").length,
      idle: tables.filter((t) => !byTable.has(t.id)).length,
      guestCount: sum((s) => (s.status === "OPEN" ? s.partySize : 0)),
    };
  }, [tablesQuery.data, sessionsQuery.data]);

  const zones = useMemo(() => {
    const grouped = new Map<
      string,
      {
        id: string;
        name: string;
        capacity: number;
        session: (typeof metrics.live)[number] | undefined;
      }[]
    >();
    for (const table of metrics.tables) {
      const key = table.zone?.trim() || "未分区";
      const list = grouped.get(key) ?? [];
      list.push({
        id: table.id,
        name: table.name,
        capacity: table.capacity,
        session: metrics.byTable.get(table.id),
      });
      grouped.set(key, list);
    }
    return [...grouped.entries()].map(([zone, items]) => ({ zone, items }));
  }, [metrics]);

  // 浮层跟着列表数据走：桌态/菜单变化后列表刷新，浮层自动切到对应状态和最新已点菜单
  const selectedTable: SelectedTable | null = useMemo(() => {
    if (!selectedTableId) return null;
    const table = metrics.tables.find((t) => t.id === selectedTableId);
    if (!table) return null;
    return { id: table.id, name: table.name, zone: table.zone, capacity: table.capacity };
  }, [metrics.tables, selectedTableId]);
  const selectedSessionId = selectedTableId
    ? (metrics.byTable.get(selectedTableId)?.id ?? null)
    : null;

  const takeoutActive = useMemo(
    () =>
      (takeoutQuery.data?.list ?? [])
        .filter((order) => order.dineType === "TAKEOUT" && TAKEOUT_ACTIVE_STATUSES.has(order.status))
        // 先来先做：最早下单的排最前
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [takeoutQuery.data],
  );

  const tableStateOf = (session: TableSession | undefined): TableDisplayState =>
    deriveTableDisplayState(session);

  const refreshAll = () => {
    setRefreshing(true);
    setNow(Date.now());
    void Promise.all([
      tablesQuery.refetch(),
      sessionsQuery.refetch(),
      takeoutQuery.refetch(),
    ]).finally(() => setRefreshing(false));
  };

  const loadError = tablesQuery.error ?? sessionsQuery.error ?? takeoutQuery.error;
  const totalTables = metrics.tables.length;

  if (!allowed) {
    return (
      <Screen edges={edges}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}>
          {!hideHeader ? (
            <View className="px-1 pb-4 pt-3">
              <Text className="text-foreground text-[28px] font-bold tracking-tight">门店</Text>
              <Text className="text-muted-foreground mt-1 text-[13px]">本店现场大盘</Text>
            </View>
          ) : null}
          <PendingFeature
            title="门店现场"
            state={{
              label: "桌台",
              app: "pending",
              backend: "ready",
              note: "当前账号没有前厅作业权限（pos:floor:write），因此不展示桌态。若你需要巡场或代客点单，请联系店长开通前厅角色。",
            }}
          />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen edges={edges} className="bg-background">
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{ paddingBottom: embedded ? 112 : 32 }}
        refreshControl={appRefreshControl(refreshing, refreshAll)}
        showsVerticalScrollIndicator={false}
      >
        {hideHeader ? (
          <View className="flex-row items-center gap-1.5 px-5 pb-2 pt-3">
            <View className="bg-primary h-1.5 w-1.5 rounded-full" />
            <Text className="text-muted-foreground text-[12px]">
              {metrics.occupied + metrics.toClear} 桌在用 · {metrics.guestCount} 位客人 · 共{" "}
              {totalTables} 张桌台
            </Text>
          </View>
        ) : (
          /* 顶部一行：返回（栈页）+ 店名 + 在桌概况（Tab 页不重复放页面名；不设刷新按钮——数据自动同步，手动下拉刷新） */
          <View className="flex-row items-center justify-between gap-2 px-5 pb-3 pt-2">
            {!embedded ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回"
                hitSlop={10}
                onPress={() => {
                  if (router.canGoBack()) router.back();
                  else router.replace("/");
                }}
                className="border-border bg-card h-9 w-9 items-center justify-center rounded-full border active:opacity-80"
              >
                <Icon as={ChevronLeft} size={18} className="text-foreground" />
              </Pressable>
            ) : null}
            <View className="flex-1">
              <Text
                className="text-foreground text-[22px] font-bold tracking-tight"
                numberOfLines={1}
              >
                {storeName}
              </Text>
              <View className="mt-1 flex-row items-center gap-1.5">
                <View className="bg-primary h-1.5 w-1.5 rounded-full" />
                <Text className="text-muted-foreground text-[12px]">
                  {metrics.occupied + metrics.toClear} 桌在用 · {metrics.guestCount} 位客人 · 共{" "}
                  {totalTables} 张桌台
                  {takeoutActive.length > 0 ? ` · 外带 ${takeoutActive.length} 单` : ""}
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* 内容区：概览卡 + 桌位（不展示营业金额） */}
        <View className="flex-1 px-4 pb-8 pt-1">
          {loadError ? <InlineError message={loadError.message} className="mb-3 mt-0" /> : null}

          {/* 三个关键数：空 / 在吃 / 待清（前台口径） */}
          <View className="flex-row gap-2.5">
            {[
              { key: "idle", label: "空闲桌", value: metrics.idle, accent: "text-foreground" },
              { key: "occupied", label: "在用桌", value: metrics.occupied, accent: "text-primary" },
              {
                key: "toClear",
                label: "待清台",
                value: metrics.toClear,
                accent: metrics.toClear > 0 ? "text-warning" : "text-foreground",
              },
            ].map((item) => (
              <View
                key={item.key}
                className="border-border/70 bg-card flex-1 rounded-2xl border px-3 py-3.5"
              >
                <Text className={`text-[24px] font-bold leading-7 ${item.accent}`}>
                  {item.value}
                </Text>
                <Text className="text-muted-foreground mt-1 text-[11px]">{item.label}</Text>
              </View>
            ))}
          </View>

          {/* 外带单：不占桌台，但同样在出餐；独立成区让现场能看见、能点进详情上菜/收款 */}
          {takeoutActive.length > 0 ? (
            <View className="mt-5">
              <View className="mb-2 flex-row items-center gap-2 px-1">
                <View className="h-3.5 w-1 rounded-full bg-amber-500" />
                <Icon as={Package} size={13} className="text-foreground" />
                <Text className="text-foreground text-[13px] font-semibold">外带单</Text>
                <Text className="text-muted-foreground text-[11px]">{takeoutActive.length} 单</Text>
              </View>
              <View className="gap-2">
                {takeoutActive.map((order) => {
                  const unpaid = order.status === "CREATED";
                  return (
                    <Pressable
                      key={order.id}
                      accessibilityRole="button"
                      accessibilityLabel={`外带单 ${shortOrderNo(order.orderNo)} ${ORDER_STATUS_LABELS[order.status] ?? order.status} 应收 ${formatMoney(order.totalAmount)}`}
                      onPress={() => setSelectedTakeoutId(order.id)}
                      className={`rounded-2xl border p-3.5 active:opacity-85 ${
                        unpaid
                          ? "border-warning/35 bg-warning/5"
                          : "border-primary/30 bg-card"
                      }`}
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <View className="flex-1">
                          <View className="flex-row flex-wrap items-center gap-1.5">
                            <Text className="text-foreground text-[15px] font-bold">
                              外带 #{shortOrderNo(order.orderNo)}
                            </Text>
                            <Text
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                                unpaid
                                  ? "bg-warning/15 text-warning"
                                  : "bg-primary/10 text-primary"
                              }`}
                            >
                              {ORDER_STATUS_LABELS[order.status] ?? order.status}
                            </Text>
                            <Text
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                                unpaid
                                  ? "bg-warning/10 text-warning"
                                  : "bg-success/10 text-success"
                              }`}
                            >
                              {unpaid ? "待收款" : "已收款"}
                            </Text>
                          </View>
                          <Text className="text-muted-foreground mt-1 text-[11px]">
                            {formatClock(order.createdAt)} 下单 · 已等{" "}
                            {formatDuration(order.createdAt, now)}
                            {order.remark ? ` · ${order.remark}` : ""}
                          </Text>
                        </View>
                        <Text className="text-foreground text-[15px] font-bold">
                          {formatMoney(order.totalAmount)}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {tablesQuery.isLoading ? <LoadingState label="正在读取桌台…" /> : null}

          {!tablesQuery.isLoading && zones.length === 0 ? (
            <View className="border-border mt-5 items-center gap-2 rounded-2xl border border-dashed p-8">
              <Icon as={Armchair} size={24} className="text-muted-foreground" />
              <Text variant="muted" className="text-center">
                本店还没有启用的桌台，请先在管理端配置桌台档案
              </Text>
            </View>
          ) : null}

          {zones.map(({ zone, items }) => {
            const occupiedInZone = items.filter((item) => item.session).length;
            return (
              <View key={zone} className="mt-5">
                <View className="mb-2 flex-row items-center gap-2 px-1">
                  <View className="bg-primary h-3.5 w-1 rounded-full" />
                  <Text className="text-foreground text-[13px] font-semibold">{zone}</Text>
                  <Text className="text-muted-foreground text-[11px]">
                    {occupiedInZone}/{items.length} 在用
                  </Text>
                </View>

                <View className="flex-row flex-wrap gap-2.5">
                  {items.map((item) => {
                    const state = tableStateOf(item.session);
                    const session = item.session;
                    const stateChip = tableStateChipText(state, session);
                    return (
                      <Pressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.name} ${stateChip}`}
                        onPress={() => setSelectedTableId(item.id)}
                        style={{ width: tableTileWidth }}
                        className={`rounded-2xl border p-3.5 active:opacity-85 ${TABLE_CARD[state]}`}
                      >
                        <View className="flex-row items-center justify-between">
                          <Text className="text-foreground text-[15px] font-bold">{item.name}</Text>
                          <View className="flex-row items-center gap-1">
                            <View
                              style={{ backgroundColor: TABLE_DOT[state] }}
                              className="h-1.5 w-1.5 rounded-full"
                            />
                            <Text
                              className={`text-[10px] font-medium ${
                                state === "TO_CLEAR"
                                  ? "text-warning"
                                  : state === "HELD"
                                    ? "text-sky-500"
                                    : "text-muted-foreground"
                              }`}
                            >
                              {stateChip}
                            </Text>
                          </View>
                        </View>

                        <View className="mt-2 flex-row items-center gap-1.5">
                          <Icon as={Users} size={12} className="text-muted-foreground" />
                          <Text className="text-muted-foreground text-[11px]">
                            {session ? `${session.partySize} 人` : `${item.capacity} 座`}
                          </Text>
                          {session ? (
                            <Text className="text-muted-foreground text-[11px]">
                              · {formatDuration(session.openedAt, now)}
                            </Text>
                          ) : null}
                        </View>

                        <View className="mt-2 flex-row items-center justify-between">
                          <Text className="text-muted-foreground flex-1 text-[11px]" numberOfLines={1}>
                            {session ? tableServingSummaryText(session) : "—"}
                          </Text>
                          {session && session.unpaidAmount > 0 ? (
                            <Text className="text-warning text-[11px] font-medium">待收款</Text>
                          ) : session ? (
                            <Text className="text-primary text-[11px] font-medium">已结清</Text>
                          ) : (
                            <Text className="text-muted-foreground text-[11px]">未开台</Text>
                          )}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })}

          <View className="bg-muted/70 mt-5 rounded-2xl p-4">
            <Text className="text-muted-foreground text-[12px] leading-5">
              {hq
                ? "总部只读视角：桌态与收银台是同一份数据（回到页面自动更新，停留时自动静默刷新），点桌卡可查看该桌已点菜单与账单明细；开台、收款、结账等由门店完成。"
                : "本页用于查看经营信息与该桌已点菜单：点桌卡可看桌况、账单汇总与菜品明细；开台点单请走底部「点单」Tab，收款、结账、清台在门店桌面收银台完成。桌态与出餐进度自动更新：下单进入出餐中，整桌等叫显示等叫，叫起后恢复出餐中，全部上齐后变为已上齐。"}
            </Text>
          </View>
        </View>
      </ScrollView>

      <TableDetailSheet
        visible={selectedTable !== null}
        table={selectedTable}
        sessionId={selectedSessionId}
        now={now}
        onClose={() => setSelectedTableId(null)}
      />

      <TakeoutDetailSheet
        visible={selectedTakeoutId !== null}
        orderId={selectedTakeoutId}
        now={now}
        onClose={() => setSelectedTakeoutId(null)}
      />
    </Screen>
  );
}
