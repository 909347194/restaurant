import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SOCKET_EVENTS, type Order, type TableSession } from "@restaurant/shared";
import { Armchair, ChevronLeft, ChevronRight, Package, Users } from "lucide-react-native";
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
  type TableDisplayState,
} from "../lib/table-serving";
import {
  tableAttentionOf,
  tableCardSummaryText,
  takeoutBadgeOf,
  type AttentionTone,
  type TakeoutBadgeTone,
} from "../lib/store-overview";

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

/** 桌卡底色：在用桌带状态色，空闲桌压成低对比底，先看到该看的桌 */
const TABLE_CARD: Record<TableDisplayState, string> = {
  IDLE: "border-border/50 bg-muted/20",
  OPENED: "border-info/30 bg-info/5",
  HELD: "border-sky-500/40 bg-sky-500/5",
  SERVING: "border-primary/40 bg-primary/5",
  SERVED: "border-success/40 bg-success/5",
  TO_CLEAR: "border-warning/45 bg-warning/10",
};

/** 桌卡右上角状态徽标（替代过去的小圆点 + 10px 灰字，远看也能分辨桌态） */
const TABLE_PILL: Record<Exclude<TableDisplayState, "IDLE">, string> = {
  OPENED: "bg-info/15 text-info",
  HELD: "bg-sky-500/15 text-sky-600",
  SERVING: "bg-primary/15 text-primary",
  SERVED: "bg-success/15 text-success",
  TO_CLEAR: "bg-warning/20 text-warning",
};

const TABLE_SUMMARY_TONE: Record<TableDisplayState, string> = {
  IDLE: "text-muted-foreground",
  OPENED: "text-muted-foreground",
  HELD: "text-sky-600",
  SERVING: "text-foreground/80",
  SERVED: "text-success",
  TO_CLEAR: "text-warning",
};

const ATTENTION_CHIP: Record<AttentionTone, { box: string; text: string }> = {
  warning: { box: "border-warning/40 bg-warning/10", text: "text-warning" },
  sky: { box: "border-sky-500/35 bg-sky-500/10", text: "text-sky-600" },
  primary: { box: "border-primary/35 bg-primary/5", text: "text-primary" },
};

const TAKEOUT_BADGE: Record<TakeoutBadgeTone, string> = {
  warning: "bg-warning/15 text-warning",
  info: "bg-info/15 text-info",
  primary: "bg-primary/15 text-primary",
};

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

  /** 优先处理提醒条：只收需要员工动作的桌（待清 / 等叫 / 待上菜 / 待收款） */
  const attentionItems = useMemo(() => {
    const rows: {
      tableId: string;
      tableName: string;
      attention: NonNullable<ReturnType<typeof tableAttentionOf>>;
      openedAt: string;
    }[] = [];
    for (const table of metrics.tables) {
      const session = metrics.byTable.get(table.id);
      if (!session) continue;
      const attention = tableAttentionOf(session);
      if (!attention) continue;
      rows.push({
        tableId: table.id,
        tableName: table.name,
        attention,
        openedAt: session.openedAt,
      });
    }
    return rows.sort(
      (a, b) =>
        a.attention.priority - b.attention.priority ||
        new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime() ||
        a.tableName.localeCompare(b.tableName, "zh-CN", { numeric: true }),
    );
  }, [metrics]);

  const takeoutUnpaid = takeoutActive.filter((order) => order.status === "CREATED").length;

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
        {!hideHeader ? (
          /* 栈页页头：返回 + 店名；概况统一交给下方唯一的总览卡，不在标题下重复一行小字 */
          <View className="flex-row items-center justify-between gap-2 px-5 pb-2 pt-2">
            <View className="flex-1 flex-row items-center gap-2.5">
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
              <Text
                className="text-foreground flex-1 text-[22px] font-bold tracking-tight"
                numberOfLines={1}
              >
                {storeName}
              </Text>
              {hq ? (
                <Text className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-[10px] font-medium">
                  总部只读
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* 内容区：总览 → 优先处理 → 外带单 → 分区桌台（不展示营业金额） */}
        <View className="flex-1 px-4 pb-8 pt-3">
          {loadError ? <InlineError message={loadError.message} className="mb-3 mt-0" /> : null}

          {totalTables > 0 ? (
            <View className="border-border/70 bg-card rounded-2xl border p-4">
              <View className="flex-row items-end justify-between gap-3">
                <View>
                  <Text className="text-muted-foreground text-[12px]">桌台在用</Text>
                  <View className="mt-0.5 flex-row items-baseline gap-1">
                    <Text className="text-primary text-[30px] font-bold leading-9">
                      {metrics.occupied}
                    </Text>
                    <Text className="text-muted-foreground text-[13px]">/ {totalTables} 桌</Text>
                  </View>
                </View>
                <View className="items-end pb-1">
                  <View className="flex-row items-center gap-1">
                    <Icon as={Users} size={13} className="text-muted-foreground" />
                    <Text className="text-foreground text-[14px] font-semibold">
                      {metrics.guestCount} 位客人
                    </Text>
                  </View>
                  <Text className="text-muted-foreground mt-1 text-[12px]">
                    空闲 {metrics.idle} 桌
                    {metrics.toClear > 0 ? (
                      <Text className="text-warning font-semibold">
                        {" · "}待清 {metrics.toClear} 桌
                      </Text>
                    ) : null}
                  </Text>
                </View>
              </View>
              <View className="bg-muted mt-3 h-1.5 flex-row overflow-hidden rounded-full">
                <View
                  className="bg-primary h-full"
                  style={{
                    width: `${totalTables > 0 ? Math.min(100, (metrics.occupied / totalTables) * 100) : 0}%`,
                  }}
                />
                <View
                  className="bg-warning h-full"
                  style={{
                    width: `${totalTables > 0 ? Math.min(100, (metrics.toClear / totalTables) * 100) : 0}%`,
                  }}
                />
              </View>
            </View>
          ) : null}

          {/* 优先处理：把“先看哪桌”提到最前，点提醒直接打开该桌详情 */}
          {attentionItems.length > 0 ? (
            <View className="border-border/70 bg-card mt-3 rounded-2xl border p-3">
              <View className="flex-row items-center justify-between px-0.5 pb-2">
                <View className="flex-row items-center gap-1.5">
                  <View className="bg-warning h-3.5 w-1 rounded-full" />
                  <Text className="text-foreground text-[13px] font-semibold">优先处理</Text>
                  <Text className="text-muted-foreground text-[11px]">
                    {attentionItems.length} 桌
                  </Text>
                </View>
                <Text className="text-muted-foreground text-[11px]">点一下看桌台</Text>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
              >
                {attentionItems.map(({ tableId, tableName, attention }) => (
                  <Pressable
                    key={tableId}
                    accessibilityRole="button"
                    accessibilityLabel={`${tableName} ${attention.label}，查看桌台`}
                    onPress={() => setSelectedTableId(tableId)}
                    className={`flex-row items-center gap-1 rounded-full border px-3 py-1.5 active:opacity-80 ${ATTENTION_CHIP[attention.tone].box}`}
                  >
                    <Text className="text-foreground text-[12px] font-semibold">{tableName}</Text>
                    <Text className={`text-[11px] font-medium ${ATTENTION_CHIP[attention.tone].text}`}>
                      {attention.label}
                    </Text>
                    <Icon
                      as={ChevronRight}
                      size={12}
                      className={ATTENTION_CHIP[attention.tone].text}
                    />
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}

          {/* 外带单：不占桌台但同样在流转；与桌卡同列宽的宫格，不再每单独占一整行 */}
          {takeoutActive.length > 0 ? (
            <View className="mt-4">
              <View className="mb-2 flex-row items-center justify-between px-1">
                <View className="flex-row items-center gap-2">
                  <View className="h-3.5 w-1 rounded-full bg-amber-500" />
                  <Icon as={Package} size={14} className="text-foreground" />
                  <Text className="text-foreground text-[14px] font-semibold">外带单</Text>
                  <Text className="text-muted-foreground text-[12px]">{takeoutActive.length} 单</Text>
                </View>
                {takeoutUnpaid > 0 ? (
                  <Text className="text-warning text-[12px] font-medium">
                    {takeoutUnpaid} 单待收款
                  </Text>
                ) : null}
              </View>
              <View className="flex-row flex-wrap gap-2.5">
                {takeoutActive.map((order) => {
                  const unpaid = order.status === "CREATED";
                  const badge = takeoutBadgeOf(order.status);
                  const remark = order.remark?.trim();
                  return (
                    <Pressable
                      key={order.id}
                      accessibilityRole="button"
                      accessibilityLabel={`外带单 ${shortOrderNo(order.orderNo)} ${badge.label} 应收 ${formatMoney(order.totalAmount)}${remark ? ` 备注 ${remark}` : ""}`}
                      onPress={() => setSelectedTakeoutId(order.id)}
                      style={{ width: tableTileWidth }}
                      className={`min-h-[92px] justify-between rounded-2xl border p-3 active:opacity-85 ${
                        unpaid ? "border-warning/40 bg-warning/5" : "border-primary/30 bg-card"
                      }`}
                    >
                      <View className="flex-row items-center justify-between gap-1.5">
                        <Text
                          className="text-foreground flex-1 text-[14px] font-bold"
                          numberOfLines={1}
                        >
                          外带 #{shortOrderNo(order.orderNo)}
                        </Text>
                        <Text
                          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${TAKEOUT_BADGE[badge.tone]}`}
                        >
                          {badge.label}
                        </Text>
                      </View>
                      <Text className="text-muted-foreground mt-1.5 text-[11px]" numberOfLines={1}>
                        {formatClock(order.createdAt)} 下单 · 已等{" "}
                        {formatDuration(order.createdAt, now)}
                      </Text>
                      <View className="mt-1.5 flex-row items-center justify-between gap-1.5">
                        <Text className="text-foreground text-[15px] font-bold">
                          {formatMoney(order.totalAmount)}
                        </Text>
                        <Text className="text-muted-foreground text-[11px]">查看</Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {tablesQuery.isLoading ? (
            <LoadingState label="正在读取桌台…" className="py-8" />
          ) : null}

          {!tablesQuery.isLoading && zones.length === 0 ? (
            <View className="border-border mt-4 items-center gap-2 rounded-2xl border border-dashed p-8">
              <Icon as={Armchair} size={24} className="text-muted-foreground" />
              <Text className="text-foreground text-[14px] font-semibold">本店暂无启用桌台</Text>
              <Text variant="muted" className="text-center text-[12px]">
                请先在管理端「桌台与区域」中启用桌台
              </Text>
            </View>
          ) : null}

          {zones.map(({ zone, items }) => {
            const openInZone = items.filter((item) => item.session?.status === "OPEN").length;
            const clearInZone = items.filter((item) => item.session?.status === "SETTLED").length;
            const idleInZone = items.length - openInZone - clearInZone;
            const zoneSummary = [
              openInZone > 0 ? `在用 ${openInZone}` : null,
              clearInZone > 0 ? `待清 ${clearInZone}` : null,
              idleInZone > 0 ? `空闲 ${idleInZone}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <View key={zone} className="mt-5">
                <View className="mb-2 flex-row items-center justify-between px-1">
                  <View className="flex-row items-center gap-2">
                    <View className="bg-primary h-3.5 w-1 rounded-full" />
                    <Text className="text-foreground text-[14px] font-semibold">{zone}</Text>
                    <Text className="text-muted-foreground text-[11px]">{items.length} 桌</Text>
                  </View>
                  <Text className="text-muted-foreground text-[12px]">{zoneSummary}</Text>
                </View>

                <View className="flex-row flex-wrap gap-2.5">
                  {items.map((item) => {
                    const state = tableStateOf(item.session);
                    const session = item.session;
                    if (!session || state === "IDLE") {
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          accessibilityLabel={`${item.name} 空闲 ${item.capacity} 座`}
                          onPress={() => setSelectedTableId(item.id)}
                          style={{ width: tableTileWidth }}
                          className="border-border/50 bg-muted/20 min-h-[92px] justify-between rounded-2xl border p-3 active:opacity-80"
                        >
                          <Text
                            className="text-foreground/80 text-[15px] font-semibold"
                            numberOfLines={1}
                          >
                            {item.name}
                          </Text>
                          <View className="mt-1.5 flex-row items-center gap-1.5">
                            <Icon as={Armchair} size={12} className="text-muted-foreground" />
                            <Text className="text-muted-foreground text-[12px]">
                              {item.capacity} 座
                            </Text>
                          </View>
                          <Text className="text-muted-foreground/80 text-[11px]">空桌 · 可入座</Text>
                        </Pressable>
                      );
                    }
                    const summary = tableCardSummaryText(session);
                    return (
                      <Pressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.name} ${TABLE_DISPLAY_STATE_LABELS[state]} ${summary}${session.unpaidAmount > 0 ? " 待收款" : ""}`}
                        onPress={() => setSelectedTableId(item.id)}
                        style={{ width: tableTileWidth }}
                        className={`min-h-[92px] justify-between rounded-2xl border p-3 active:opacity-85 ${TABLE_CARD[state]}`}
                      >
                        <View className="flex-row items-center justify-between gap-1.5">
                          <Text
                            className="text-foreground flex-1 text-[15px] font-bold"
                            numberOfLines={1}
                          >
                            {item.name}
                          </Text>
                          <Text
                            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${TABLE_PILL[state]}`}
                          >
                            {TABLE_DISPLAY_STATE_LABELS[state]}
                          </Text>
                        </View>

                        <View className="mt-1.5 flex-row items-center gap-1.5">
                          <Icon as={Users} size={12} className="text-muted-foreground" />
                          <Text
                            className="text-muted-foreground flex-1 text-[12px]"
                            numberOfLines={1}
                          >
                            {session.partySize} 人 · 已坐 {formatDuration(session.openedAt, now)}
                          </Text>
                        </View>

                        <View className="mt-1.5 flex-row items-center justify-between gap-1.5">
                          <Text
                            className={`flex-1 text-[12px] font-medium ${TABLE_SUMMARY_TONE[state]}`}
                            numberOfLines={1}
                          >
                            {summary}
                          </Text>
                          {session.unpaidAmount > 0 ? (
                            <Text className="text-warning shrink-0 text-[11px] font-semibold">
                              待收款
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })}

          <Text className="text-muted-foreground mt-6 px-2 text-center text-[11px] leading-4">
            {hq
              ? "总部只读视角：点桌台查看已点菜单与账单明细，开台、收款与清台由门店完成。"
              : "点桌台查看账单与上菜；开台点单请走底部「点单」，收款与清台在桌面收银台完成。"}
          </Text>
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
