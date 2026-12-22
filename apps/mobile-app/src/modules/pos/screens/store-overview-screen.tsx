import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Armchair, ChevronLeft, Users } from "lucide-react-native";
import { router, useFocusEffect } from "expo-router";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { gridTileWidth } from "@/src/core/ui/responsive";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos, isHeadquarters } from "@/src/core/permissions/access";
import { useStoreName } from "@/src/modules/profile/api";
import { posApi, posKeys } from "../api";
import { TableDetailSheet, type SelectedTable } from "../components/table-detail-sheet";
import { formatDuration } from "../lib/format";

type Occupancy = "IDLE" | "OCCUPIED" | "TO_CLEAR";

const OCCUPANCY_TEXT: Record<Occupancy, string> = {
  IDLE: "空闲",
  OCCUPIED: "用餐中",
  TO_CLEAR: "待清台",
};

const OCCUPANCY_CARD: Record<Occupancy, string> = {
  IDLE: "border-border/70 bg-card",
  OCCUPIED: "border-primary/35 bg-primary/5",
  TO_CLEAR: "border-warning/40 bg-warning/10",
};

const OCCUPANCY_DOT: Record<Occupancy, string> = {
  IDLE: "#B8BFC9",
  OCCUPIED: "#089151",
  TO_CLEAR: "#C76005",
};

/**
 * 门店（底部第 2 格）：本店现场大盘 + 现场作业台，参照前台收银台的"一眼看清"信息结构。
 *
 * 给谁用：店长/经理巡场、服务员找空桌/开台/收款、老板在外面看一眼店里现在怎么样。
 * 大盘只回答四个问题：**还有几张空桌 / 几桌在吃 / 几桌待清 / 还有多少钱没收**。
 * 数据来自桌台档案 + 桌会话两个接口。**本页只展示桌态与客流，不展示营业金额**（用户 2026-12-21 要求）；
 * 账单金额只在点开桌卡后的桌台详情浮层里出现（收款/结账必须看到应收金额）。
 *
 * 点桌卡打开「桌台详情浮层」（TableDetailSheet）：开台 / 看单 / 逐单收款 / 结账 / 清台 / 重新开台，
 * 全部走现有员工接口，权限按前厅（pos:floor:write）与收银（pos:cashier:write）门控；
 * 代客点单与加菜不在这里做——走底部「点单」Tab 的员工入口（方案设计中）。
 * 桌面端（desktop-cashier）仍是正式收银台，这里是"移动现场台"，用的同一份数据与同一套接口。
 */
export function StoreOverviewScreen({
  embedded = false,
  storeId: storeIdProp,
}: {
  embedded?: boolean;
  /** 指定门店（总部从门店列表进入 `/pos/tables?storeId=…`）；不传取当前账号所属门店 */
  storeId?: string | null;
} = {}) {
  const user = useSessionStore((state) => state.user);
  // 桌台宫格随视口列数变化（竖屏 2 列 → 横屏 / 宽屏 3~4 列）
  const { width: windowWidth } = useWindowDimensions();
  const { width: tableTileWidth } = gridTileWidth(windowWidth);
  const storeId = storeIdProp ?? user?.storeId ?? null;
  const storeName = useStoreName(storeId);
  const hq = isHeadquarters(user);
  // 门店视角：前厅作业权限（pos:floor:write）才能看现场大盘；
  // 总部职能域：跨店只读巡检（桌台 / 桌会话读接口登录即可 + 数据范围；写操作由桌台详情浮层按 POS 权限隐藏）
  const allowed = Boolean(storeId) && (canUsePos(user, "floor") || hq);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);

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
    // 桌态是现场共享数据：停留时后台静默轮询（不闪 loading），App 回到前台由 query focus 自动重拉
    refetchInterval: 15_000,
  });

  /**
   * 回到本页（切回门店 Tab / 从点单或桌台浮层返回）立即静默同步一次：
   * 在点单页刚开台、刚下过单，回来不该再等下一个轮询周期。首次挂载交给 useQuery 自己拉，不重复请求。
   */
  const focusedOnceRef = useRef(false);
  // 只依赖稳定的 refetch 引用：查询结果对象每次渲染都是新引用，放进依赖会让聚焦回调随每次渲染重跑
  const refetchTables = tablesQuery.refetch;
  const refetchSessions = sessionsQuery.refetch;
  useFocusEffect(
    useCallback(() => {
      if (!focusedOnceRef.current) {
        focusedOnceRef.current = true;
        return;
      }
      if (!allowed) return;
      void refetchTables();
      void refetchSessions();
    }, [allowed, refetchSessions, refetchTables]),
  );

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

  // 浮层跟着列表数据走：开台/结账/清台后列表刷新，浮层自动切到对应状态（清台后由浮层自己关闭）
  const selectedTable: SelectedTable | null = useMemo(() => {
    if (!selectedTableId) return null;
    const table = metrics.tables.find((t) => t.id === selectedTableId);
    if (!table) return null;
    return { id: table.id, name: table.name, zone: table.zone, capacity: table.capacity };
  }, [metrics.tables, selectedTableId]);
  const selectedSessionId = selectedTableId
    ? (metrics.byTable.get(selectedTableId)?.id ?? null)
    : null;

  const occupancyOf = (session: { status: string } | undefined): Occupancy => {
    if (!session) return "IDLE";
    return session.status === "SETTLED" ? "TO_CLEAR" : "OCCUPIED";
  };

  const refreshAll = () => {
    setRefreshing(true);
    setNow(Date.now());
    void Promise.all([tablesQuery.refetch(), sessionsQuery.refetch()]).finally(() =>
      setRefreshing(false),
    );
  };

  const loadError = tablesQuery.error ?? sessionsQuery.error;
  const totalTables = metrics.tables.length;

  if (!allowed) {
    return (
      <Screen edges={["top", "left", "right"]}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}>
          <View className="px-1 pb-4 pt-3">
            <Text className="text-foreground text-[28px] font-bold tracking-tight">门店</Text>
            <Text className="text-muted-foreground mt-1 text-[13px]">本店现场大盘</Text>
          </View>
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
    <Screen edges={["top", "left", "right"]} className="bg-background">
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{ paddingBottom: embedded ? 112 : 32 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refreshAll}
            tintColor="#089151"
            colors={["#089151"]}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* 顶部一行：返回（栈页）+ 店名 + 在桌概况（Tab 页不重复放页面名；不设刷新按钮——数据自动同步，手动下拉刷新） */}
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
              </Text>
            </View>
          </View>

        </View>

        {/* 内容区：概览卡 + 桌位（不展示营业金额） */}
        <View className="flex-1 px-4 pb-8 pt-1">
          {loadError ? <InlineError message={loadError.message} className="mb-3 mt-0" /> : null}

          {/* 三个关键数：空 / 在吃 / 待清（前台口径） */}
          <View className="flex-row gap-2.5">
            {[
              { key: "idle", label: "空闲桌", value: metrics.idle, accent: "text-foreground" },
              { key: "occupied", label: "用餐中", value: metrics.occupied, accent: "text-primary" },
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
                    const occupancy = occupancyOf(item.session);
                    const session = item.session;
                    return (
                      <Pressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.name} ${OCCUPANCY_TEXT[occupancy]}`}
                        onPress={() => setSelectedTableId(item.id)}
                        style={{ width: tableTileWidth }}
                        className={`rounded-2xl border p-3.5 active:opacity-85 ${OCCUPANCY_CARD[occupancy]}`}
                      >
                        <View className="flex-row items-center justify-between">
                          <Text className="text-foreground text-[15px] font-bold">{item.name}</Text>
                          <View className="flex-row items-center gap-1">
                            <View
                              style={{ backgroundColor: OCCUPANCY_DOT[occupancy] }}
                              className="h-1.5 w-1.5 rounded-full"
                            />
                            <Text className="text-muted-foreground text-[10px]">
                              {OCCUPANCY_TEXT[occupancy]}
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
                          <Text className="text-muted-foreground text-[11px]">
                            {session ? `已点 ${session.orderCount} 单` : "—"}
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
                ? "总部只读视角：桌态与收银台是同一份数据（回到页面自动更新，停留时每 15 秒静默刷新），点桌卡可查看桌况与账单；开台、收款、结账等店内作业由门店账号在门店端完成。"
                : "点桌卡进入现场作业：空闲桌可开台，用餐中可看单、逐单收款、结账，待清台可清台或重新开台。桌态与收银台是同一份数据（回到页面自动更新，停留时每 15 秒静默刷新）；本页不显示营业金额，点开桌卡才看账单与收款。代客点单 / 加菜走底部「点单」Tab。 正式收银、打印与退款仍在门店桌面端完成，两端不会各记一套账。"}
            </Text>
          </View>
        </View>
      </ScrollView>

      <TableDetailSheet
        visible={selectedTable !== null}
        table={selectedTable}
        sessionId={selectedSessionId}
        storeId={storeId}
        now={now}
        onClose={() => setSelectedTableId(null)}
      />
    </Screen>
  );
}
