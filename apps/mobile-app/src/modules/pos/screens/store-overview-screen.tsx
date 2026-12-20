import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Armchair, RefreshCw, Users } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { Screen } from "@/src/core/ui/screen";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { featureState } from "@/src/core/features/availability";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canUsePos } from "@/src/core/permissions/access";
import { useStoreName } from "@/src/modules/profile/api";
import { formatMoney } from "@/src/shared/format/money";
import { posApi, posKeys } from "../api";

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
  IDLE: "#C9CFCB",
  OCCUPIED: "#0F4C3A",
  TO_CLEAR: "#C08A2E",
};

/** 开台时长：不足 1 小时只显示分钟，超过则 `1h20m`（前台喊"这桌坐了多久"时按这个口径） */
function formatDuration(fromIso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * 门店（底部第 2 格）：本店现场大盘，参照前台收银台的"一眼看清"信息结构。
 *
 * 给谁用：店长/经理巡场、服务员找空桌、老板在外面看一眼店里现在怎么样。
 * 只回答四个问题：**还有几张空桌 / 几桌在吃 / 几桌待清 / 还有多少钱没收**。
 *
 * 数据全部来自两个只读接口（桌台档案 + 桌会话），金额由服务端按订单快照汇总，
 * App 只做求和与展示；开台/代客点单/收款等写操作留给后续里程碑（页内如实标注）。
 * 桌面端（desktop-cashier）仍是正式收银台，这里是"移动巡场视图"，不是第二套收银系统。
 */
export function StoreOverviewScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const user = useSessionStore((state) => state.user);
  const storeId = user?.storeId ?? null;
  const storeName = useStoreName(storeId);
  const allowed = Boolean(storeId) && canUsePos(user, "floor");
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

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
    refetchInterval: 30_000,
  });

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
      totalAmount: sum((s) => s.totalAmount),
      paidAmount: sum((s) => s.paidAmount),
      unpaidAmount: sum((s) => s.unpaidAmount),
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
    <Screen edges={["top", "left", "right"]} className="bg-primary">
      <ScrollView
        className="flex-1 bg-primary"
        contentContainerStyle={{ paddingBottom: embedded ? 112 : 32 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refreshAll} tintColor="#FFFFFF" />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* 现场头图：店名 + 在桌人数 + 三个关键数（空桌/在吃/待清） */}
        <View className="px-5 pb-14 pt-3">
          <View className="flex-row items-start justify-between">
            <View className="flex-1">
              <Text className="text-primary-foreground/65 text-[12px]">门店现场</Text>
              <Text
                className="text-primary-foreground mt-1 text-[26px] font-bold tracking-tight"
                numberOfLines={1}
              >
                {storeName}
              </Text>
              <View className="bg-primary-foreground/10 mt-2 flex-row items-center gap-1.5 self-start rounded-full px-2.5 py-1">
                <View style={{ backgroundColor: "#7CE0A3" }} className="h-1.5 w-1.5 rounded-full" />
                <Text className="text-primary-foreground/85 text-[11px]">
                  {metrics.occupied + metrics.toClear} 桌在用 · {metrics.guestCount} 位客人
                </Text>
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="刷新门店现场"
              onPress={refreshAll}
              className="bg-primary-foreground/15 h-10 w-10 items-center justify-center rounded-full active:opacity-80"
            >
              <Icon as={RefreshCw} size={18} className="text-primary-foreground" />
            </Pressable>
          </View>
        </View>

        {/* 米白 Sheet：概览卡 + 营业数字 + 桌位 */}
        <View className="bg-background -mt-8 flex-1 rounded-t-[28px] px-4 pb-8 pt-6">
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

          {/* 营业数字：只算"在用/待清"的桌，口径与前台收银台一致 */}
          <View className="border-border/70 bg-card mt-3 rounded-3xl border p-4">
            <View className="flex-row items-center justify-between">
              <Text className="text-foreground text-[14px] font-bold">营业金额</Text>
              <Text className="text-muted-foreground text-[11px]">
                共 {metrics.live.length} 桌 · {totalTables} 张在册桌台
              </Text>
            </View>

            <View className="mt-3 flex-row items-end justify-between">
              <View>
                <Text className="text-muted-foreground text-[11px]">累计消费</Text>
                <Text className="text-foreground mt-0.5 text-[22px] font-bold leading-7">
                  {formatMoney(metrics.totalAmount)}
                </Text>
              </View>
              <View className="items-end">
                <Text className="text-muted-foreground text-[11px]">未收</Text>
                <Text
                  className={`mt-0.5 text-[22px] font-bold leading-7 ${
                    metrics.unpaidAmount > 0 ? "text-destructive" : "text-foreground"
                  }`}
                >
                  {formatMoney(metrics.unpaidAmount)}
                </Text>
              </View>
            </View>

            <View className="bg-muted mt-3 h-1.5 overflow-hidden rounded-full">
              <View
                className="bg-primary h-full rounded-full"
                style={{
                  width: `${metrics.totalAmount > 0 ? Math.round((metrics.paidAmount / metrics.totalAmount) * 100) : 0}%`,
                }}
              />
            </View>
            <Text className="text-muted-foreground mt-1.5 text-[11px]">
              已收 {formatMoney(metrics.paidAmount)}
            </Text>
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

                <View className="flex-row flex-wrap justify-between gap-y-3">
                  {items.map((item) => {
                    const occupancy = occupancyOf(item.session);
                    const session = item.session;
                    return (
                      <Pressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.name} ${OCCUPANCY_TEXT[occupancy]}`}
                        onPress={() =>
                          Alert.alert(
                            `${item.name} · ${OCCUPANCY_TEXT[occupancy]}`,
                            session
                              ? `${session.partySize} 人 · 开台 ${formatDuration(session.openedAt, now)}\n累计 ${formatMoney(session.totalAmount)}，未收 ${formatMoney(session.unpaidAmount)}\n\n代客加菜/移动结账在下一里程碑接入（接口已就绪），正式收银仍在桌面端。`
                              : `空闲 · ${item.capacity} 座\n\n开台与代客点单在下一里程碑接入（接口已就绪：POST /table-sessions、POST /orders）。`,
                          )
                        }
                        className={`w-[48.5%] rounded-2xl border p-3.5 active:opacity-85 ${OCCUPANCY_CARD[occupancy]}`}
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

                        <View className="mt-2 flex-row items-end justify-between">
                          <Text className="text-foreground text-[15px] font-semibold">
                            {session ? formatMoney(session.totalAmount) : "—"}
                          </Text>
                          {session && session.unpaidAmount > 0 ? (
                            <Text className="text-destructive text-[11px] font-medium">
                              未收 {formatMoney(session.unpaidAmount)}
                            </Text>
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

          <View className="mt-5">
            <PendingFeature
              title="开台、代客加菜与移动结账"
              state={featureState("posOrdering")}
              className="mt-0"
            />
          </View>

          <View className="bg-muted/70 mt-3 rounded-2xl p-4">
            <Text className="text-muted-foreground text-[12px] leading-5">
              这里是巡场视图：桌态与金额来自收银台同一份数据（每 30 秒自动刷新）。
              正式收银、打印与退款仍在门店桌面端完成，两端不会各记一套账。
            </Text>
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}
